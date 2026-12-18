/**
 * The permission matrix, checked against the real API: each test is one action and lists the
 * status every kind of user gets. "Público" in the matrix is three actors here: a visitor with no
 * session, a user with no organization and the admin of another one, so every row also proves
 * that a role is worth nothing outside its organization.
 *
 * Every cell of the matrix (`matriz_permisos.md`, outside the repo) has a test here, and that file
 * names it. A change to who may do something changes the test and the matrix together.
 *
 * Needs the database and Redis of `npm run start:dev`. It creates its own data and deletes it.
 */
import type request from 'supertest';
import { PermissionsWorld, type Actor } from './permissions.testing.js';

type MatrixActor = Exclude<Actor, 'adminOfB' | 'editorOfBoth'>;
/** Expected status per actor. `adminOfB` has to get the same as `outsider`. */
type Expected = Record<MatrixActor, number>;

// From no access to full access: whoever is refused tries before anyone changes the data.
const ORDER: Actor[] = [
  'anonymous',
  'outsider',
  'adminOfB',
  'member',
  'editor',
  'admin',
  'sysadmin',
];

describe('Permission matrix (e2e)', () => {
  let world: PermissionsWorld;

  beforeAll(async () => {
    world = await PermissionsWorld.create();
  }, 60_000);

  afterAll(async () => {
    await world?.destroy();
  }, 60_000);

  /** Makes the same request as every actor and compares all the statuses at once. */
  async function expectStatuses(
    expected: Expected,
    send: (actor: Actor) => request.Test | Promise<request.Response>,
  ): Promise<void> {
    const actual: Partial<Record<Actor, number>> = {};
    for (const actor of ORDER) actual[actor] = (await send(actor)).status;
    expect(actual).toEqual({ ...expected, adminOfB: expected.outsider });
  }

  const everyone = (status: number): Expected => ({
    anonymous: status,
    outsider: status,
    member: status,
    editor: status,
    admin: status,
    sysadmin: status,
  });
  /** Allowed from `member` up. */
  const members = (ok: number, outsider = 403): Expected => ({
    ...everyone(ok),
    anonymous: 401,
    outsider,
  });
  /** Allowed from `editor` up. */
  const editors = (ok: number, outsider = 403): Expected => ({
    ...members(ok, outsider),
    member: 403,
  });
  /** Allowed from `admin` up. */
  const admins = (ok: number, outsider = 403): Expected => ({
    ...editors(ok, outsider),
    editor: 403,
  });
  const onlySysadmin = (ok: number): Expected => ({
    ...admins(ok),
    admin: 403,
  });

  describe('People and organizations', () => {
    it('creates an organization: only the sysadmin', async () => {
      const { email } = await world.prisma.user.findUniqueOrThrow({
        where: { id: world.userIds.outsider },
      });
      await expectStatuses(onlySysadmin(201), (actor) => {
        const slug = world.unique('org');
        return world
          .request(actor, 'post', '/organizations')
          .send({ name: slug, slug, firstAdmin: { email } });
      });
    });

    describe('creating an organization with its first admin', () => {
      const password = 'Temporal-e2e-2026';
      const create = (body: object) => {
        const slug = world.unique('org');
        return world
          .request('sysadmin', 'post', '/organizations')
          .send({ name: slug, slug, ...body });
      };
      const membersOf = (organizationId: string) =>
        world.prisma.organizationMember.findMany({
          where: { organizationId },
          select: { userId: true, role: true },
        });

      it('creates the account of a new person, who is its only member', async () => {
        const email = world.uniqueEmail('first-admin');
        const res = await create({
          firstAdmin: { email, fullName: 'E2E first admin', password },
        });
        expect(res.status).toBe(201);
        expect(res.body.firstAdmin.accountCreated).toBe(true);
        // The sysadmin who created it is not a member.
        expect(await membersOf(res.body.id)).toEqual([
          { userId: res.body.firstAdmin.userId, role: 'ADMIN' },
        ]);
        const { accessToken } = await world.must(
          world
            .request('anonymous', 'post', '/auth/login')
            .send({ email, password }),
        );
        expect(accessToken).toEqual(expect.any(String));
      });

      it('makes an existing account its admin without changing it', async () => {
        const userId = world.userIds.member;
        const before = await world.prisma.user.findUniqueOrThrow({
          where: { id: userId },
        });
        const res = await create({
          firstAdmin: {
            email: before.email.toUpperCase(),
            fullName: 'Another name',
            password,
          },
        });
        expect(res.body.firstAdmin).toEqual({ userId, accountCreated: false });
        expect(await membersOf(res.body.id)).toEqual([
          { userId, role: 'ADMIN' },
        ]);
        expect(
          await world.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
        ).toEqual(before);
      });

      it('lets the sysadmin name themselves', async () => {
        const { email } = await world.prisma.user.findUniqueOrThrow({
          where: { id: world.userIds.sysadmin },
        });
        const res = await create({ firstAdmin: { email } });
        expect(await membersOf(res.body.id)).toEqual([
          { userId: world.userIds.sysadmin, role: 'ADMIN' },
        ]);
      });

      it('leaves neither organization nor account when it fails', async () => {
        const email = world.uniqueEmail('failed');
        const taken = world.unique('org');
        await world.prisma.organization.create({
          data: { name: taken, slug: taken },
        });
        const attempts: [object, number, string][] = [
          [{}, 400, 'validation_error'],
          [{ firstAdmin: { email } }, 400, 'new_account_details_required'],
          [
            {
              name: taken,
              slug: taken,
              firstAdmin: { email, fullName: 'E2E', password },
            },
            409,
            'organization_slug_taken',
          ],
        ];
        const organizations = await world.prisma.organization.count();
        for (const [body, status, code] of attempts) {
          const res = await create(body);
          expect([res.status, res.body.code]).toEqual([status, code]);
        }
        expect(await world.prisma.organization.count()).toBe(organizations);
        expect(await world.prisma.user.count({ where: { email } })).toBe(0);
      });
    });

    it('deletes an organization: only the sysadmin', async () => {
      // `admin` is an admin of this one too: the role is not enough.
      const slug = world.unique('org');
      const { id } = await world.prisma.organization.create({
        data: {
          name: slug,
          slug,
          members: { create: { userId: world.userIds.admin, role: 'ADMIN' } },
        },
      });
      await expectStatuses(onlySysadmin(204), (actor) =>
        world.request(actor, 'delete', `/organizations/${id}`),
      );
      const gone = await world.request(
        'sysadmin',
        'get',
        `/organizations/${id}`,
      );
      expect(gone.status).toBe(404);
    });

    it('adds members and changes their role: admin and sysadmin', async () => {
      await expectStatuses(admins(201), (actor) =>
        world
          .request(actor, 'post', `/organizations/${world.orgA}/members`)
          .send({ userId: world.userIds.editorOfBoth, role: 'EDITOR' }),
      );
    });

    it('removes a member: admin and sysadmin', async () => {
      const userId = world.userIds.outsider;
      await expectStatuses(admins(200), async (actor) => {
        const membership = { userId, organizationId: world.orgA };
        // `outsider` is a member only while others try to remove it, never when it is its turn.
        if (actor !== 'outsider') {
          await world.prisma.organizationMember.upsert({
            where: { userId_organizationId: membership },
            create: { ...membership, role: 'MEMBER' },
            update: {},
          });
        }
        const res = await world.request(
          actor,
          'delete',
          `/organizations/${world.orgA}/members/${userId}`,
        );
        await world.prisma.organizationMember.deleteMany({ where: membership });
        return res;
      });
    });

    it('never leaves an organization without an admin', async () => {
      const members = `/organizations/${world.orgA}/members`;
      const userId = world.userIds.admin;
      const demoted = await world
        .request('admin', 'post', members)
        .send({ userId, role: 'EDITOR' });
      const removed = await world.request(
        'sysadmin',
        'delete',
        `${members}/${userId}`,
      );
      for (const res of [demoted, removed]) {
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('last_admin');
      }
    });

    it('views who the members are: members; anyone else only gets how many', async () => {
      const path = `/organizations/${world.orgA}`;
      const bodies: Partial<Record<Actor, request.Response['body']>> = {};
      await expectStatuses(
        { ...everyone(200), anonymous: 401 },
        async (actor) => {
          const res = await world.request(actor, 'get', path);
          bodies[actor] = res.body;
          return res;
        },
      );
      const members = await world.prisma.organizationMember.findMany({
        where: { organizationId: world.orgA },
        include: { user: true },
      });
      for (const actor of ['member', 'editor', 'admin', 'sysadmin'] as const) {
        const listed = bodies[actor].members.map(
          (member: {
            role: string;
            user: { fullName: string; email: string };
          }) => [member.role, member.user.fullName, member.user.email],
        );
        expect(listed, actor).toHaveLength(members.length);
        expect(listed, actor).toEqual(
          expect.arrayContaining(
            members.map(({ role, user }) => [role, user.fullName, user.email]),
          ),
        );
        expect(listed[0][0], actor).toBe('ADMIN');
      }
      for (const actor of ['outsider', 'adminOfB'] as const) {
        expect(bodies[actor]._count.members, actor).toBe(members.length);
        // Nothing in the whole answer identifies a member.
        const text = JSON.stringify(bodies[actor]);
        for (const { userId, user } of members) {
          for (const secret of [userId, user.fullName, user.email]) {
            expect(text.includes(secret), `${actor}: ${secret}`).toBe(false);
          }
        }
      }
    });

    it('registers people in an organization: admin and sysadmin', async () => {
      const path = `/organizations/${world.orgA}/members/by-email`;
      const password = 'Temporal-e2e-2026';
      const created: string[] = [];
      await expectStatuses(admins(201), async (actor) => {
        const email = world.uniqueEmail('person');
        const res = await world
          .request(actor, 'post', path)
          .send({ email, role: 'EDITOR', fullName: 'E2E person', password });
        const account = await world.prisma.user.findUnique({
          where: { email },
        });
        // Whoever is refused leaves no account behind.
        expect(account !== null, actor).toBe(res.status === 201);
        if (res.status === 201) {
          expect(res.body).toMatchObject({
            role: 'EDITOR',
            accountCreated: true,
          });
          expect(JSON.stringify(res.body)).not.toContain('password');
          expect(account!.isSysadmin).toBe(false);
          created.push(email);
        }
        return res;
      });
      for (const email of created) {
        const { accessToken } = await world.must(
          world
            .request('anonymous', 'post', '/auth/login')
            .send({ email, password }),
        );
        // The password is temporary: the session only reaches the account until the person chooses their own.
        const me = await world.must(
          world.requestWithToken(accessToken, 'get', '/users/me'),
        );
        expect(me).toMatchObject({ email, mustChangePassword: true });
        const { id } = await world.prisma.user.findUniqueOrThrow({
          where: { email },
        });
        expect(
          await world.prisma.organizationMember.findMany({
            where: { userId: id },
            select: { role: true, organizationId: true },
          }),
        ).toEqual([{ role: 'EDITOR', organizationId: world.orgA }]);
      }
    });

    it('adds someone who has an account without changing it', async () => {
      const path = `/organizations/${world.orgA}/members/by-email`;
      const userId = world.userIds.adminOfB;
      const find = () =>
        world.prisma.user.findUniqueOrThrow({ where: { id: userId } });
      const before = await find();
      const person = {
        email: before.email.toUpperCase(),
        role: 'MEMBER',
        fullName: 'Another name',
        password: 'Another-pass-2026',
      };
      try {
        const added = await world.must(
          world.request('admin', 'post', path).send(person),
        );
        expect(added).toMatchObject({
          userId,
          role: 'MEMBER',
          accountCreated: false,
          user: { fullName: before.fullName, email: before.email },
        });
        expect(await find()).toEqual(before);

        const again = await world
          .request('admin', 'post', path)
          .send({ ...person, role: 'ADMIN' });
        expect([again.status, again.body.code]).toEqual([
          409,
          'already_member',
        ]);
        const membership = { userId, organizationId: world.orgA };
        expect(
          await world.prisma.organizationMember.findUniqueOrThrow({
            where: { userId_organizationId: membership },
          }),
        ).toMatchObject({ role: 'MEMBER' });
      } finally {
        await world.prisma.organizationMember.deleteMany({
          where: { userId, organizationId: world.orgA },
        });
      }
    });

    it('asks for the name and password of someone who has no account', async () => {
      const email = world.uniqueEmail('incomplete');
      const path = `/organizations/${world.orgA}/members/by-email`;
      for (const extra of [{}, { fullName: 'E2E' }]) {
        const res = await world
          .request('admin', 'post', path)
          .send({ email, role: 'MEMBER', ...extra });
        expect([res.status, res.body.code]).toEqual([
          400,
          'new_account_details_required',
        ]);
      }
      expect(await world.prisma.user.count({ where: { email } })).toBe(0);
    });

    it('creates one account when two organizations register the same person at once', async () => {
      const person = {
        email: world.uniqueEmail('twice'),
        role: 'MEMBER',
        fullName: 'E2E twice',
        password: 'Temporal-e2e-2026',
      };
      const responses = await Promise.all(
        [world.orgA, world.orgB].map((id) =>
          world
            .request(
              'sysadmin',
              'post',
              `/organizations/${id}/members/by-email`,
            )
            .send(person),
        ),
      );
      expect(responses.map((res) => res.status)).toEqual([201, 201]);
      expect(responses.map((res) => res.body.accountCreated).sort()).toEqual([
        false,
        true,
      ]);
      expect(responses[0].body.userId).toBe(responses[1].body.userId);
    });

    it('keeps creating accounts without an organization to the sysadmin', async () => {
      await expectStatuses(onlySysadmin(201), (actor) =>
        world.request(actor, 'post', '/auth/register').send({
          email: world.uniqueEmail('register'),
          fullName: 'E2E register',
          password: 'Temporal-e2e-2026',
        }),
      );
    });
  });

  describe('Accounts (sysadmin)', () => {
    const temporary = 'Temporal-e2e-2026';
    const login = (email: string, password: string) =>
      world
        .request('anonymous', 'post', '/auth/login')
        .send({ email, password });
    const me = (token: string) =>
      world.requestWithToken(token, 'get', '/users/me');

    it('lists, deactivates, reactivates and resets: only the sysadmin', async () => {
      await expectStatuses(onlySysadmin(200), (actor) =>
        world.request(actor, 'get', '/users'),
      );
      const person = await world.createPerson('matrix');
      for (const path of ['deactivate', 'reactivate']) {
        await expectStatuses(onlySysadmin(200), (actor) =>
          world.request(actor, 'post', `/users/${person.id}/${path}`),
        );
      }
      await expectStatuses(onlySysadmin(200), (actor) =>
        world
          .request(actor, 'post', `/users/${person.id}/password`)
          .send({ password: temporary }),
      );
    });

    it('finds accounts by name or email and never shows a password', async () => {
      const person = await world.createPerson('findable', { a: 'MEMBER' });
      const { total, items } = await world.must(
        world
          .request('sysadmin', 'get', '/users')
          .query({ q: person.email.toUpperCase() }),
      );
      expect(total).toBe(1);
      expect(items[0]).toMatchObject({
        id: person.id,
        isActive: true,
        memberships: [{ role: 'MEMBER', organization: { id: world.orgA } }],
      });
      expect(JSON.stringify(items)).not.toMatch(/passwordHash|\$2b\$/);
      const inactive = await world.must(
        world
          .request('sysadmin', 'get', '/users')
          .query({ q: person.email, status: 'inactive' }),
      );
      expect(inactive.total).toBe(0);
    });

    it('deactivating closes the sessions; reactivating lets the same password in', async () => {
      const person = await world.createPerson('deactivated', { a: 'MEMBER' });
      const res = await world.request(
        'sysadmin',
        'post',
        `/users/${person.id}/deactivate`,
      );
      expect(res.body).toMatchObject({ id: person.id, isActive: false });
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2b\$/);
      expect((await me(person.token)).status).toBe(401);
      expect((await login(person.email, person.password)).status).toBe(401);

      await world.must(
        world.request('sysadmin', 'post', `/users/${person.id}/reactivate`),
      );
      // The old session stays closed: only a new login works.
      expect((await me(person.token)).status).toBe(401);
      const { accessToken } = (await login(person.email, person.password)).body;
      expect((await me(accessToken)).status).toBe(200);
    });

    it('resetting the password closes the sessions and only the new one works', async () => {
      const person = await world.createPerson('reset');
      const res = await world
        .request('sysadmin', 'post', `/users/${person.id}/password`)
        .send({ password: temporary });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2b\$/);
      expect((await me(person.token)).status).toBe(401);
      expect((await login(person.email, person.password)).status).toBe(401);
      expect((await login(person.email, temporary)).status).toBe(201);
      const weak = await world
        .request('sysadmin', 'post', `/users/${person.id}/password`)
        .send({ password: 'short' });
      expect(weak.body.code).toBe('validation_error');
    });

    it('does not let the sysadmin deactivate or reset their own account', async () => {
      const own = world.userIds.sysadmin;
      for (const [path, body] of [
        ['deactivate', {}],
        ['password', { password: temporary }],
      ] as const) {
        const res = await world
          .request('sysadmin', 'post', `/users/${own}/${path}`)
          .send(body);
        expect([res.status, res.body.code]).toEqual([400, 'own_account']);
      }
      expect((await world.request('sysadmin', 'get', '/users/me')).status).toBe(
        200,
      );
    });

    it('refuses to deactivate the only active admin, naming the organization', async () => {
      const slug = world.unique('org');
      const person = await world.createPerson('only-admin');
      const org = await world.prisma.organization.create({
        data: {
          name: slug,
          slug,
          members: { create: { userId: person.id, role: 'ADMIN' } },
        },
      });
      const deactivate = () =>
        world.request('sysadmin', 'post', `/users/${person.id}/deactivate`);
      const refused = await deactivate();
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({
        code: 'account_is_last_admin',
        params: { organizations: [{ id: org.id, name: slug }] },
      });

      // A deactivated second admin does not count; an active one does.
      const second = await world.createPerson('second-admin');
      await world.prisma.organizationMember.create({
        data: { organizationId: org.id, userId: second.id, role: 'ADMIN' },
      });
      await world.must(
        world.request('sysadmin', 'post', `/users/${second.id}/deactivate`),
      );
      expect((await deactivate()).status).toBe(409);
      const demote = await world
        .request('sysadmin', 'post', `/organizations/${org.id}/members`)
        .send({ userId: person.id, role: 'MEMBER' });
      expect([demote.status, demote.body.code]).toEqual([409, 'last_admin']);

      await world.must(
        world.request('sysadmin', 'post', `/users/${second.id}/reactivate`),
      );
      expect((await deactivate()).status).toBe(200);
    });

    it('does not add a deactivated account to an organization', async () => {
      const person = await world.createPerson('inactive-join');
      await world.must(
        world.request('sysadmin', 'post', `/users/${person.id}/deactivate`),
      );
      const slug = world.unique('org');
      const attempts = [
        world
          .request('admin', 'post', `/organizations/${world.orgA}/members`)
          .send({ userId: person.id, role: 'MEMBER' }),
        world
          .request(
            'admin',
            'post',
            `/organizations/${world.orgA}/members/by-email`,
          )
          .send({ email: person.email, role: 'MEMBER' }),
        world.request('sysadmin', 'post', '/organizations').send({
          name: slug,
          slug,
          firstAdmin: { email: person.email },
        }),
      ];
      for (const attempt of attempts) {
        const res = await attempt;
        expect([res.status, res.body.code]).toEqual([409, 'account_inactive']);
      }
      expect(
        await world.prisma.organizationMember.count({
          where: { userId: person.id },
        }),
      ).toBe(0);
      expect(await world.prisma.organization.count({ where: { slug } })).toBe(
        0,
      );
    });
  });

  describe('Temporary passwords', () => {
    const temporary = 'Temporal-e2e-2026';
    const own = 'Propia-e2e-2026';
    const login = (email: string, password: string) =>
      world
        .request('anonymous', 'post', '/auth/login')
        .send({ email, password });
    const changePassword = (
      token: string,
      currentPassword: string,
      newPassword: string,
    ) =>
      world
        .requestWithToken(token, 'patch', '/users/me/password')
        .send({ currentPassword, newPassword });

    /** An account an admin of A creates by email, logged in with its temporary password. */
    async function newPerson(name: string) {
      const email = world.uniqueEmail(name);
      await world.must(
        world
          .request(
            'admin',
            'post',
            `/organizations/${world.orgA}/members/by-email`,
          )
          .send({
            email,
            role: 'EDITOR',
            fullName: `E2E ${name}`,
            password: temporary,
          }),
      );
      const { accessToken } = (await login(email, temporary)).body;
      return { email, token: accessToken as string };
    }

    it('only lets a temporary password see the account and change it', async () => {
      const { token } = await newPerson('temporary');
      const me = await world.requestWithToken(token, 'get', '/users/me');
      expect([me.status, me.body.mustChangePassword]).toEqual([200, true]);
      for (const [method, path] of [
        ['get', '/users/me/organizations'],
        ['get', '/organizations'],
        ['get', `/organizations/${world.orgA}/datasets`],
        ['get', '/harmonizer/surveys'],
        ['patch', '/users/me'],
        // Downloads have their own guard (they also take vistrace's tokens): it asks the same.
        [
          'get',
          `${world.datasetPath(world.privateDataset.id)}/resources/${world.privateDataset.resourceId}/download`,
        ],
        [
          'post',
          `${world.datasetPath(world.privateDataset.id)}/resources/${world.privateDataset.resourceId}/download`,
        ],
      ] as const) {
        const res = await world
          .requestWithToken(token, method, path)
          .send({ fullName: 'Otro' });
        expect([path, res.status, res.body.code]).toEqual([
          path,
          403,
          'password_change_required',
        ]);
      }
    });

    it('asks for a different password with the usual rules, then opens everything', async () => {
      const { email, token } = await newPerson('chooses');
      const same = await changePassword(token, temporary, temporary);
      expect([same.status, same.body.code]).toEqual([400, 'same_password']);
      const weak = await changePassword(token, temporary, 'short');
      expect(weak.body.code).toBe('validation_error');

      const { accessToken } = await world.must(
        changePassword(token, temporary, own),
      );
      expect(
        (
          await world.requestWithToken(
            accessToken,
            'get',
            `/organizations/${world.orgA}/datasets`,
          )
        ).status,
      ).toBe(200);
      expect((await login(email, temporary)).status).toBe(401);
      expect((await login(email, own)).status).toBe(201);
    });

    it('also comes with a reset by the sysadmin and with /auth/register', async () => {
      const person = await world.createPerson('reset-temporary');
      await world.must(
        world
          .request('sysadmin', 'post', `/users/${person.id}/password`)
          .send({ password: temporary }),
      );
      const registered = world.uniqueEmail('registered');
      await world.must(
        world
          .request('sysadmin', 'post', '/auth/register')
          .send({
            email: registered,
            fullName: 'E2E registered',
            password: temporary,
          }),
      );
      for (const email of [person.email, registered]) {
        const { accessToken } = (await login(email, temporary)).body;
        const res = await world.requestWithToken(
          accessToken,
          'get',
          '/organizations',
        );
        expect(res.body.code).toBe('password_change_required');
      }
      // Accounts that chose their own password are not touched.
      expect(
        (await world.request('member', 'get', '/organizations')).status,
      ).toBe(200);
    });

    it('logs in and refuses a second account whatever the case of the email', async () => {
      const person = await world.createPerson('case');
      expect(
        (await login(person.email.toUpperCase(), person.password)).status,
      ).toBe(201);
      const twin = await world
        .request('sysadmin', 'post', '/auth/register')
        .send({
          email: person.email.toUpperCase(),
          fullName: 'E2E twin',
          password: temporary,
        });
      expect([twin.status, twin.body.code]).toEqual([
        409,
        'email_already_registered',
      ]);
    });
  });

  describe('Datasets and analyses', () => {
    it('views and downloads a public analysis: anyone', async () => {
      const catalog = `/public/catalog/${world.publicDataset.publicAnalysis.slug}`;
      for (const path of [
        catalog,
        `${catalog}/preview`,
        `${catalog}/download`,
      ]) {
        await expectStatuses(everyone(200), (actor) =>
          world.request(actor, 'get', path),
        );
      }
    });

    it('opens a public analysis in vistrace: anyone', async () => {
      const path = `/public/catalog/${world.publicDataset.publicAnalysis.slug}/vistrace-handoff`;
      await expectStatuses(everyone(200), (actor) =>
        world.request(actor, 'get', path),
      );
    });

    it('keeps an analysis out of the catalog unless it and its dataset are public', async () => {
      for (const { slug } of [
        world.publicDataset.privateAnalysis,
        world.privateDataset.publicAnalysis,
      ]) {
        await expectStatuses(everyone(404), (actor) =>
          world.request(actor, 'get', `/public/catalog/${slug}`),
        );
      }
    });

    it('views a private dataset and its analyses: members', async () => {
      const dataset = world.datasetPath(world.privateDataset.id);
      const analysis = `${dataset}/analyses/${world.privateDataset.privateAnalysis.id}`;
      for (const path of [
        dataset,
        `${dataset}/resources`,
        `${dataset}/analyses`,
        analysis,
        `${analysis}/data`,
      ]) {
        await expectStatuses(members(200, 404), (actor) =>
          world.request(actor, 'get', path),
        );
      }
    });

    it('lists private datasets only to members', async () => {
      const { id } = world.privateDataset;
      for (const path of [
        '/datasets',
        `/organizations/${world.orgA}/datasets`,
      ]) {
        for (const actor of [
          'outsider',
          'adminOfB',
          'member',
          'editor',
          'admin',
          'sysadmin',
        ] as const) {
          const res = await world
            .request(actor, 'get', path)
            .query({ limit: 200 });
          const listed = res.body.items.some(
            (dataset: { id: string }) => dataset.id === id,
          );
          expect(listed, `${actor} in ${path}`).toBe(
            actor !== 'outsider' && actor !== 'adminOfB',
          );
        }
      }
    });

    it('hides the private analyses of a public dataset from anyone outside the organization', async () => {
      const analyses = `${world.datasetPath(world.publicDataset.id)}/analyses`;
      const { id } = world.publicDataset.privateAnalysis;
      await expectStatuses(members(200, 404), (actor) =>
        world.request(actor, 'get', `${analyses}/${id}`),
      );
      const listed = await world.request('outsider', 'get', analyses);
      expect(
        listed.body.map((analysis: { id: string }) => analysis.id),
      ).toEqual([world.publicDataset.publicAnalysis.id]);
    });

    it('downloads private files and results: members', async () => {
      const dataset = world.datasetPath(world.privateDataset.id);
      for (const path of [
        `${dataset}/resources/${world.privateDataset.resourceId}/download`,
        `${dataset}/analyses/${world.privateDataset.privateAnalysis.id}/download`,
      ]) {
        await expectStatuses(members(200), (actor) =>
          world.request(actor, 'get', path),
        );
      }
    });

    it('gives members a link to download private files and results, valid once and without a session', async () => {
      const dataset = world.datasetPath(world.privateDataset.id);
      for (const path of [
        `${dataset}/resources/${world.privateDataset.resourceId}/download`,
        `${dataset}/analyses/${world.privateDataset.privateAnalysis.id}/download`,
      ]) {
        const links: Partial<Record<Actor, string>> = {};
        await expectStatuses(members(201), async (actor) => {
          const res = await world.request(actor, 'post', path);
          if (res.status === 201) links[actor] = res.body.url;
          return res;
        });
        const url = links.member!;
        expect(url).toMatch(/^\/downloads\/[\w-]{43}$/);
        const file = await world
          .request('anonymous', 'get', url)
          .buffer(true)
          .parse((res, done) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => done(null, Buffer.concat(chunks)));
          });
        expect(file.status).toBe(200);
        expect((file.body as Buffer).subarray(0, 4).toString()).toBe('PAR1');
        expect(file.headers['content-length']).toBe(
          String((file.body as Buffer).length),
        );
        expect(file.headers['cache-control']).toBe('no-store');
        const again = await world.request('anonymous', 'get', url);
        expect([again.status, again.body.code]).toEqual([
          404,
          'download_not_found',
        ]);
      }
    });

    it('queries private data with SQL: members', async () => {
      const path = `${world.datasetPath(world.privateDataset.id)}/resources/${world.privateDataset.resourceId}/query`;
      await expectStatuses(members(201), (actor) =>
        world
          .request(actor, 'post', path)
          .send({ sql: 'SELECT * FROM data LIMIT 1' }),
      );
    });

    it('opens private data in vistrace: members, and only editors may save back', async () => {
      const dataset = world.datasetPath(world.privateDataset.id);
      const path = `${dataset}/resources/${world.privateDataset.resourceId}/vistrace-handoff`;
      const urls: Partial<Record<Actor, string>> = {};
      await expectStatuses(members(200), async (actor) => {
        const res = await world.request(actor, 'get', path);
        urls[actor] = res.body.url;
        return res;
      });
      for (const actor of ['member', 'editor', 'admin', 'sysadmin'] as const) {
        const token = new URL(urls[actor]!).searchParams.get('handoff');
        const { result } = await world.must(
          world
            .request(
              'anonymous',
              'post',
              '/api/3/action/duckdb_consume_handoff',
            )
            .send({ token }),
        );
        const maySave = actor !== 'member';
        expect(result.ibero_context.canPublish, actor).toBe(maySave);
        expect(Boolean(result.ibero_context.publishToken), actor).toBe(maySave);
      }
    });

    it('previews an analysis by steps: members', async () => {
      const { resourceId } = world.privateDataset;
      await expectStatuses(members(201), (actor) =>
        world
          .request(
            actor,
            'post',
            `${world.datasetPath(world.privateDataset.id)}/analyses/preview`,
          )
          .send({ resourceId, steps: [{ op: 'limit', params: { n: 1 } }] }),
      );
    });

    it('creates, edits and publishes a dataset: editors', async () => {
      await expectStatuses(editors(201), (actor) => {
        const slug = world.unique('dataset');
        return world
          .request(actor, 'post', `/organizations/${world.orgA}/datasets`)
          .send({ title: slug, slug, visibility: 'PUBLIC' });
      });
      const id = await world.createDataset('PRIVATE');
      await expectStatuses(editors(200), (actor) =>
        world
          .request(actor, 'patch', world.datasetPath(id))
          .send({ visibility: 'PUBLIC' }),
      );
      await expectStatuses(editors(201), (actor) =>
        world.uploadResource(actor, id),
      );
    });

    it('creates, edits and publishes an analysis: editors', async () => {
      const { id, resourceId } = world.privateDataset;
      const analyses = `${world.datasetPath(id)}/analyses`;
      await expectStatuses(editors(201), (actor) =>
        world
          .request(actor, 'post', analyses)
          .send(world.analysisBody(resourceId, 'PUBLIC')),
      );
      const analysis = await world.createAnalysis(id, resourceId, 'PRIVATE');
      await expectStatuses(editors(200), (actor) =>
        world
          .request(actor, 'patch', `${analyses}/${analysis.id}`)
          .send(world.analysisBody(resourceId, 'PUBLIC')),
      );
    });

    it('deletes a dataset: admins', async () => {
      await expectStatuses(admins(204), async (actor) =>
        world.request(
          actor,
          'delete',
          world.datasetPath(await world.createDataset('PRIVATE')),
        ),
      );
    });

    it('deletes an analysis: admins', async () => {
      const { id, resourceId } = world.privateDataset;
      await expectStatuses(admins(204), async (actor) => {
        const analysis = await world.createAnalysis(id, resourceId, 'PRIVATE');
        return world.request(
          actor,
          'delete',
          `${world.datasetPath(id)}/analyses/${analysis.id}`,
        );
      });
    });

    it('views and downloads a public dataset: anyone', async () => {
      const { slug, resourceId } = world.publicDataset;
      const dataset = `/public/datasets/${slug}`;
      for (const path of [
        dataset,
        `${dataset}/resources/${resourceId}/download`,
      ]) {
        await expectStatuses(everyone(200), (actor) =>
          world.request(actor, 'get', path),
        );
      }
      const listed = await world
        .request('anonymous', 'get', '/public/datasets')
        .query({ q: slug, limit: 100 });
      expect(
        listed.body.items.map((item: { name: string }) => item.name),
      ).toContain(slug);
    });

    it('keeps a private dataset out of the public routes, even for its members', async () => {
      const { slug, resourceId } = world.privateDataset;
      const dataset = `/public/datasets/${slug}`;
      for (const path of [
        dataset,
        `${dataset}/resources/${resourceId}/download`,
      ]) {
        await expectStatuses(everyone(404), (actor) =>
          world.request(actor, 'get', path),
        );
      }
      const listed = await world
        .request('anonymous', 'get', '/public/datasets')
        .query({ q: slug, limit: 100 });
      // Search is by substring: other test datasets may match, but never this one.
      expect(
        listed.body.items.map((item: { name: string }) => item.name),
      ).not.toContain(slug);
    });

    it('shows a public dataset without its owner or its private analyses', async () => {
      const { slug, publicAnalysis } = world.publicDataset;
      const { body } = await world.request(
        'anonymous',
        'get',
        `/public/datasets/${slug}`,
      );
      expect(body.analyses).toEqual([
        { name: publicAnalysis.slug, title: publicAnalysis.slug },
      ]);
      expect(body.resources).toHaveLength(1);
      for (const key of ['ownerId', 'owner', 'visibility', 'editVersion']) {
        expect(body).not.toHaveProperty(key);
      }
      expect(JSON.stringify(body)).not.toMatch(/storageKey|@/);
    });

    it('downloads from a public dataset only its own files', async () => {
      const path = `/public/datasets/${world.publicDataset.slug}/resources/${world.privateDataset.resourceId}/download`;
      await expectStatuses(everyone(404), (actor) =>
        world.request(actor, 'get', path),
      );
    });
  });

  describe('Survey harmonizer', () => {
    it('views and downloads a survey: members', async () => {
      const survey = `/harmonizer/surveys/${world.surveyId}`;
      const edition = `/harmonizer/datasets/${world.editionId}`;
      for (const path of [
        survey,
        `${survey}/variables`,
        `${survey}/codebooks`,
        `${survey}/harmonized`,
        `${survey}/harmonized.csv`,
        `${edition}/mapping`,
        `${edition}/harmonized`,
        `${edition}/original.csv`,
      ]) {
        await expectStatuses(members(200, 404), (actor) =>
          world.request(actor, 'get', path),
        );
      }
    });

    it('lists a survey only to members', async () => {
      for (const actor of [
        'outsider',
        'adminOfB',
        'member',
        'editor',
        'admin',
        'sysadmin',
      ] as const) {
        const res = await world
          .request(actor, 'get', '/harmonizer/surveys')
          .query({ limit: 200 });
        const listed = res.body.items.some(
          (survey: { id: string }) => survey.id === world.surveyId,
        );
        expect(listed, actor).toBe(
          actor !== 'outsider' && actor !== 'adminOfB',
        );
      }
    });

    it('closes a survey without an organization to everyone but the sysadmin', async () => {
      // As it was left when its organization was deleted. `editor` created it: that is not enough.
      const surveyId = await world.createOrphanSurvey();
      const editionId = await world.createEdition(surveyId, 'sysadmin');
      const hidden: Expected = {
        ...everyone(404),
        anonymous: 401,
        sysadmin: 200,
      };
      for (const path of [
        `/harmonizer/surveys/${surveyId}`,
        `/harmonizer/surveys/${surveyId}/variables`,
        `/harmonizer/datasets/${editionId}/mapping`,
        `/harmonizer/datasets/${editionId}/original.csv`,
      ]) {
        await expectStatuses(hidden, (actor) =>
          world.request(actor, 'get', path),
        );
      }
      for (const actor of [
        'outsider',
        'member',
        'editor',
        'admin',
        'sysadmin',
      ] as const) {
        const { items, organizations } = await world.must(
          world
            .request(actor, 'get', '/harmonizer/surveys')
            .query({ limit: 200, organizationId: 'none' }),
        );
        const listed = items.some(
          (survey: { id: string }) => survey.id === surveyId,
        );
        const offered = organizations.some(
          (option: { id: string | null }) => option.id === null,
        );
        expect({ listed, offered }, actor).toEqual(
          actor === 'sysadmin'
            ? { listed: true, offered: true }
            : { listed: false, offered: false },
        );
      }
    });

    it('assigns an organization to a survey without one: only the sysadmin', async () => {
      const surveyId = await world.createOrphanSurvey();
      const survey = `/harmonizer/surveys/${surveyId}`;
      await expectStatuses(onlySysadmin(200), (actor) =>
        world
          .request(actor, 'patch', survey)
          .send({ organizationId: world.orgA }),
      );
      // From here on it is a survey of A like any other.
      await expectStatuses(members(200, 404), (actor) =>
        world.request(actor, 'get', survey),
      );
      await expectStatuses(editors(200), (actor) =>
        world.request(actor, 'patch', survey).send({ description: 'e2e' }),
      );
    });

    it('never moves a survey to another organization', async () => {
      const path = `/harmonizer/surveys/${world.surveyId}`;
      for (const organizationId of [world.orgB, null]) {
        for (const [actor, status, code] of [
          ['editorOfBoth', 403, 'survey_organization_sysadmin_only'],
          ['admin', 403, 'survey_organization_sysadmin_only'],
          ['sysadmin', 409, 'survey_organization_already_set'],
        ] as const) {
          const res = await world
            .request(actor, 'patch', path)
            .send({ organizationId, description: 'moved' });
          expect([res.status, res.body.code], actor).toEqual([status, code]);
        }
      }
      const same = await world.must(
        world
          .request('editor', 'patch', path)
          .send({ organizationId: world.orgA }),
      );
      expect(same.organizationId).toBe(world.orgA);
      expect(same.description).not.toBe('moved');
    });

    it('rejects an organization that does not exist', async () => {
      const surveyId = await world.createOrphanSurvey();
      const res = await world
        .request('sysadmin', 'patch', `/harmonizer/surveys/${surveyId}`)
        .send({ organizationId: 'missing' });
      expect([res.status, res.body.code]).toEqual([
        404,
        'organization_not_found',
      ]);
    });

    it('keeps the first of two assignments made at once', async () => {
      const surveyId = await world.createOrphanSurvey();
      const responses = await Promise.all(
        [world.orgA, world.orgB].map((organizationId) =>
          world
            .request('sysadmin', 'patch', `/harmonizer/surveys/${surveyId}`)
            .send({ organizationId }),
        ),
      );
      expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
      const saved = await world.must(
        world.request('sysadmin', 'get', `/harmonizer/surveys/${surveyId}`),
      );
      expect(saved.organizationId).toBe(
        responses.find((res) => res.status === 200)!.body.organizationId,
      );
    });

    it('creates and edits a survey, and uploads editions: editors', async () => {
      await expectStatuses(editors(201), (actor) =>
        world
          .request(actor, 'post', '/harmonizer/surveys')
          .send({ name: world.unique('survey'), organizationId: world.orgA }),
      );
      await expectStatuses(editors(200), (actor) =>
        world
          .request(actor, 'patch', `/harmonizer/surveys/${world.surveyId}`)
          .send({ description: 'e2e' }),
      );
      const surveyId = await world.createSurvey();
      await expectStatuses(editors(201), (actor) =>
        world.uploadEdition(actor, surveyId),
      );
    });

    it('deletes an edition: editors', async () => {
      const surveyId = await world.createSurvey();
      await expectStatuses(editors(204), async (actor) =>
        world.request(
          actor,
          'delete',
          `/harmonizer/datasets/${await world.createEdition(surveyId)}`,
        ),
      );
    });

    it('deletes a whole survey: admins', async () => {
      // With an edition inside: being able to delete the edition does not extend to the survey.
      await expectStatuses(admins(204), async (actor) => {
        const surveyId = await world.createSurvey();
        await world.createEdition(surveyId);
        const survey = `/harmonizer/surveys/${surveyId}`;
        const res = await world.request(actor, 'delete', survey);
        const left = await world.request('sysadmin', 'get', survey);
        expect(left.status, actor).toBe(res.status === 204 ? 404 : 200);
        return res;
      });
    });

    it('saves a harmonized view in a dataset: editors', async () => {
      const id = await world.createDataset('PRIVATE');
      await expectStatuses(editors(201), (actor) =>
        world
          .request(
            actor,
            'post',
            `${world.datasetPath(id)}/resources/from-harmonizer`,
          )
          .send({ surveyId: world.surveyId }),
      );
    });

    it('saves a view of one organization in a dataset of another: an editor of both', async () => {
      const id = await world.createDataset('PRIVATE', world.orgB);
      const path = `${world.datasetPath(id, world.orgB)}/resources/from-harmonizer`;
      const membership = {
        userId: world.userIds.editorOfBoth,
        organizationId: world.orgA,
      };
      const setRoleInA = (role: 'EDITOR' | 'MEMBER') =>
        world.prisma.organizationMember.update({
          where: { userId_organizationId: membership },
          data: { role },
        });
      const expectResult = async (
        actor: Actor,
        status: number,
        code?: string,
      ) => {
        // The whole survey and one of its editions follow the same rule.
        for (const body of [
          { surveyId: world.surveyId },
          { editionId: world.editionId },
        ]) {
          const res = await world.request(actor, 'post', path).send(body);
          expect([res.status, res.body.code], actor).toEqual([status, code]);
        }
      };

      await expectResult('editorOfBoth', 201);
      await expectResult('sysadmin', 201);
      // Edits the survey but not the dataset.
      await expectResult('editor', 403, 'insufficient_role');
      // Edits the dataset but cannot see the survey.
      await expectResult('adminOfB', 404, 'survey_not_found');
      // Edits the dataset and only reads the survey.
      await setRoleInA('MEMBER');
      try {
        await expectResult('editorOfBoth', 403, 'survey_view_role_required');
      } finally {
        await setRoleInA('EDITOR');
      }
      const saved = await world.must(
        world.request(
          'sysadmin',
          'get',
          `${world.datasetPath(id, world.orgB)}/resources`,
        ),
      );
      expect(saved).toHaveLength(4);
    });

    it('offers as a destination only the datasets one can edit', async () => {
      const inA = world.publicDataset.id;
      const inB = await world.createDataset('PUBLIC', world.orgB);
      for (const [actor, a, b] of [
        ['outsider', false, false],
        ['member', false, false],
        ['editor', true, false],
        ['admin', true, false],
        ['adminOfB', false, true],
        ['editorOfBoth', true, true],
        ['sysadmin', true, true],
      ] as const) {
        const { items } = await world.must(
          world
            .request(actor, 'get', '/datasets')
            .query({ editable: 'true', limit: 200 }),
        );
        const ids = items.map((dataset: { id: string }) => dataset.id);
        expect([ids.includes(inA), ids.includes(inB)], actor).toEqual([a, b]);
      }
    });
  });
});
