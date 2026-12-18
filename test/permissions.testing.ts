/**
 * The world `permissions.e2e-spec.ts` runs in: two organizations, one user per column of the
 * permission matrix, and content of every kind in organization A.
 *
 * Users and organizations are written straight to the database, so the setup does not depend on
 * the permissions under test nor on the password of the local sysadmin. Everything carries
 * `PREFIX`, and `destroy` removes it through the services, which also delete the stored files.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DuckDBInstance } from '@duckdb/node-api';
import { OrgRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { SurveysService } from '../src/modules/harmonizer/surveys/surveys.service.js';
import { OrganizationsService } from '../src/modules/organizations/organizations.service.js';
import { PrismaService } from '../src/modules/prisma/prisma.service.js';
import { HttpExceptionFilter } from '../src/shared/filters/http-exception.filter.js';

export const PREFIX = 'e2e-permisos-';
const EMAIL_DOMAIN = '@e2e.invalid';

/**
 * Who makes a request. Roles are those in organization A; `adminOfB` administers only B and
 * `editorOfBoth` edits in A and in B.
 */
export type Actor =
  | 'anonymous'
  | 'outsider'
  | 'adminOfB'
  | 'member'
  | 'editor'
  | 'admin'
  | 'sysadmin'
  | 'editorOfBoth';

type SignedIn = Exclude<Actor, 'anonymous'>;
type OrgKey = 'a' | 'b';

const USERS: Record<
  SignedIn,
  { sysadmin?: boolean; roles: Partial<Record<OrgKey, OrgRole>> }
> = {
  outsider: { roles: {} },
  adminOfB: { roles: { b: OrgRole.ADMIN } },
  member: { roles: { a: OrgRole.MEMBER } },
  editor: { roles: { a: OrgRole.EDITOR } },
  admin: { roles: { a: OrgRole.ADMIN } },
  sysadmin: { sysadmin: true, roles: {} },
  editorOfBoth: { roles: { a: OrgRole.EDITOR, b: OrgRole.EDITOR } },
};

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface DatasetFixture {
  id: string;
  slug: string;
  resourceId: string;
  publicAnalysis: { id: string; slug: string };
  privateAnalysis: { id: string; slug: string };
}

/**
 * A Parquet of a few hundred bytes. Small on purpose: a refused upload is answered before its body
 * is read, and a large one would fail with EPIPE instead of returning the status.
 */
async function smallParquet(): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), PREFIX));
  try {
    const file = join(dir, 'small.parquet');
    const connection = await (
      await DuckDBInstance.create(':memory:')
    ).connect();
    await connection.run(
      `COPY (SELECT * FROM (VALUES (30, 1), (41, 2)) AS t(edad, sexo)) TO '${file}' (FORMAT parquet)`,
    );
    connection.closeSync();
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class PermissionsWorld {
  readonly userIds = {} as Record<SignedIn, string>;
  orgA!: string;
  orgB!: string;
  publicDataset!: DatasetFixture;
  privateDataset!: DatasetFixture;
  /** Survey of A, with one mapped edition. */
  surveyId!: string;
  editionId!: string;

  private readonly tokens = {} as Record<SignedIn, string>;
  private readonly run = randomBytes(4).toString('hex');
  private readonly password = randomBytes(16).toString('hex');
  private sequence = 0;

  private constructor(
    readonly app: INestApplication,
    readonly prisma: PrismaService,
    private readonly parquet: Buffer,
  ) {}

  static async create(): Promise<PermissionsWorld> {
    // Only used to build links: nothing is sent to vistrace.
    process.env.VISTRACE_URL ??= 'http://localhost:4201';
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: ['error'] });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    app.useGlobalFilters(new HttpExceptionFilter());
    // Listening for the whole run: otherwise supertest opens and closes the server on every request.
    await app.listen(0, '127.0.0.1');

    const world = new PermissionsWorld(
      app,
      app.get(PrismaService),
      await smallParquet(),
    );
    try {
      await world.clean(); // what a run that was killed may have left
      await world.createPeople();
      await world.createContent();
    } catch (err) {
      await world.destroy();
      throw err;
    }
    return world;
  }

  async destroy(): Promise<void> {
    try {
      await this.clean();
    } finally {
      await this.app.close();
    }
  }

  /** A name no other record has: slugs and survey names are unique in the whole database. */
  unique(name: string): string {
    this.sequence += 1;
    return `${PREFIX}${this.run}-${name}-${this.sequence}`;
  }

  /** An email with no account. An account created with it is deleted at the end. */
  uniqueEmail(name: string): string {
    return `${this.unique(name)}${EMAIL_DOMAIN}`;
  }

  /**
   * A new account with its own session, for tests that change the account itself (deactivating it, resetting its
   * password) and must not touch the actors of the matrix. `roles` makes it a member of A or B.
   */
  async createPerson(
    name: string,
    roles: Partial<Record<OrgKey, OrgRole>> = {},
  ): Promise<{ id: string; email: string; password: string; token: string }> {
    const email = this.uniqueEmail(name);
    const orgs: Record<OrgKey, string> = { a: this.orgA, b: this.orgB };
    const { id } = await this.prisma.user.create({
      data: {
        email,
        fullName: `E2E ${name}`,
        passwordHash: await bcrypt.hash(this.password, 4),
        memberships: {
          create: (Object.entries(roles) as [OrgKey, OrgRole][]).map(
            ([key, role]) => ({ organizationId: orgs[key], role }),
          ),
        },
      },
    });
    const { accessToken } = await this.must(
      this.request('anonymous', 'post', '/auth/login').send({
        email,
        password: this.password,
      }),
    );
    return { id, email, password: this.password, token: accessToken };
  }

  /** An unsent request with a session that is not one of the actors. */
  requestWithToken(token: string, method: Method, path: string): request.Test {
    return request(this.app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${token}`);
  }

  /** An unsent request with the session of `actor`, to add a body or a file to it. */
  request(actor: Actor, method: Method, path: string): request.Test {
    const req = request(this.app.getHttpServer())[method](path);
    return actor === 'anonymous'
      ? req
      : req.set('Authorization', `Bearer ${this.tokens[actor]}`);
  }

  /** Sends a request the setup needs; any answer but a success stops the run. */
  async must(req: request.Test) {
    const res = await req;
    if (!res.ok)
      throw new Error(
        `${res.request.method} ${res.request.url}: ${res.status} ${res.text}`,
      );
    return res.body;
  }

  datasetPath(datasetId: string, organizationId = this.orgA): string {
    return `/organizations/${organizationId}/datasets/${datasetId}`;
  }

  async createDataset(
    visibility: 'PUBLIC' | 'PRIVATE',
    organizationId = this.orgA,
  ): Promise<string> {
    const slug = this.unique('dataset');
    const dataset = await this.must(
      this.request(
        'sysadmin',
        'post',
        `/organizations/${organizationId}/datasets`,
      ).send({
        title: slug,
        slug,
        visibility,
      }),
    );
    return dataset.id;
  }

  analysisBody(
    resourceId: string,
    visibility: 'PUBLIC' | 'PRIVATE' = 'PRIVATE',
  ) {
    const slug = this.unique('analysis');
    return {
      resourceId,
      title: slug,
      slug,
      folder: 'e2e',
      visibility,
      steps: [{ op: 'limit', params: { n: 3 } }],
    };
  }

  async createAnalysis(
    datasetId: string,
    resourceId: string,
    visibility: 'PUBLIC' | 'PRIVATE',
  ): Promise<{ id: string; slug: string }> {
    const { id, slug } = await this.must(
      this.request(
        'editor',
        'post',
        `${this.datasetPath(datasetId)}/analyses`,
      ).send(this.analysisBody(resourceId, visibility)),
    );
    return { id, slug };
  }

  async createSurvey(): Promise<string> {
    const survey = await this.must(
      this.request('editor', 'post', '/harmonizer/surveys').send({
        name: this.unique('survey'),
        organizationId: this.orgA,
      }),
    );
    return survey.id;
  }

  /** A survey as it is left when its organization is deleted. `editor` created it. */
  async createOrphanSurvey(): Promise<string> {
    const id = await this.createSurvey();
    await this.prisma.harmonizerSurvey.update({
      where: { id },
      data: { organizationId: null },
    });
    return id;
  }

  uploadEdition(actor: Actor, surveyId: string): request.Test {
    return this.request(actor, 'post', '/harmonizer/upload')
      .field({
        name: this.unique('edition'),
        year: '2020',
        surveyId,
        design: 'census',
        unit: 'person',
      })
      .attach('file', Buffer.from('EDAD,SEXO\n30,1\n41,2\n'), 'edition.csv');
  }

  async createEdition(
    surveyId: string,
    actor: Actor = 'editor',
  ): Promise<string> {
    return (await this.must(this.uploadEdition(actor, surveyId))).datasetId;
  }

  uploadResource(actor: Actor, datasetId: string): request.Test {
    return this.request(
      actor,
      'post',
      `${this.datasetPath(datasetId)}/resources`,
    ).attach('file', this.parquet, 'small.parquet');
  }

  private async createPeople(): Promise<void> {
    const orgs = {} as Record<OrgKey, string>;
    for (const key of ['a', 'b'] as const) {
      const slug = this.unique(`org-${key}`);
      orgs[key] = (
        await this.prisma.organization.create({ data: { name: slug, slug } })
      ).id;
    }
    this.orgA = orgs.a;
    this.orgB = orgs.b;

    // Random password used only in this run: few rounds keep the setup fast.
    const passwordHash = await bcrypt.hash(this.password, 4);
    for (const [actor, { sysadmin, roles }] of Object.entries(USERS) as [
      SignedIn,
      (typeof USERS)[SignedIn],
    ][]) {
      const email = `${PREFIX}${this.run}-${actor.toLowerCase()}${EMAIL_DOMAIN}`;
      const user = await this.prisma.user.create({
        data: {
          email,
          fullName: `E2E ${actor}`,
          passwordHash,
          isSysadmin: sysadmin ?? false,
          memberships: {
            create: (Object.entries(roles) as [OrgKey, OrgRole][]).map(
              ([key, role]) => ({
                organizationId: orgs[key],
                role,
              }),
            ),
          },
        },
      });
      this.userIds[actor] = user.id;
      const { accessToken } = await this.must(
        this.request('anonymous', 'post', '/auth/login').send({
          email,
          password: this.password,
        }),
      );
      this.tokens[actor] = accessToken;
    }
  }

  private async createContent(): Promise<void> {
    this.publicDataset = await this.createFullDataset('PUBLIC');
    this.privateDataset = await this.createFullDataset('PRIVATE');
    this.surveyId = await this.createSurvey();
    this.editionId = await this.createEdition(this.surveyId);
    await this.must(
      this.request(
        'editor',
        'put',
        `/harmonizer/datasets/${this.editionId}/mapping`,
      ).send({
        columns: ['EDAD', 'SEXO'].map((column) => ({
          column,
          choice: '__new__',
          newName: column,
        })),
      }),
    );
  }

  private async createFullDataset(
    visibility: 'PUBLIC' | 'PRIVATE',
  ): Promise<DatasetFixture> {
    const id = await this.createDataset(visibility);
    const { id: resourceId } = await this.must(
      this.uploadResource('editor', id),
    );
    const { slug } = await this.prisma.dataset.findUniqueOrThrow({
      where: { id },
      select: { slug: true },
    });
    return {
      id,
      slug,
      resourceId,
      publicAnalysis: await this.createAnalysis(id, resourceId, 'PUBLIC'),
      privateAnalysis: await this.createAnalysis(id, resourceId, 'PRIVATE'),
    };
  }

  /** Deletes every record with the prefix, and only those. Users go last: datasets point to them. */
  private async clean(): Promise<void> {
    const surveys = await this.prisma.harmonizerSurvey.findMany({
      where: { name: { startsWith: PREFIX } },
      select: { id: true },
    });
    for (const { id } of surveys)
      await this.app.get(SurveysService).removeSurvey(id);
    const organizations = await this.prisma.organization.findMany({
      where: { slug: { startsWith: PREFIX } },
      select: { id: true },
    });
    for (const { id } of organizations)
      await this.app.get(OrganizationsService).remove(id);
    await this.prisma.user.deleteMany({
      where: { email: { startsWith: PREFIX, endsWith: EMAIL_DOMAIN } },
    });
  }
}
