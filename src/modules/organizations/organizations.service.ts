import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrgRole, Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';
import type { CreateOrganizationDto } from './dto/create-organization.dto.js';
import { SALT_ROUNDS } from '../auth/auth.service.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import type { AddMemberDto } from './dto/add-member.dto.js';
import type { AddMemberByEmailDto } from './dto/add-member-by-email.dto.js';
import type { PersonDto } from './dto/person.dto.js';

export type OrganizationSort = 'recent' | 'name-asc' | 'name-desc' | 'datasets-desc' | 'members-desc';

export interface ListOrganizationsParams {
  q?: string;
  /** Extra free-text terms, each ANDed with the rest (filter panel selections). */
  terms?: string[];
  sort?: OrganizationSort;
  limit?: number;
  offset?: number;
}

/** What the members of an organization see of each other. */
const MEMBER_USER = { select: { id: true, email: true, fullName: true } } as const;

/** A new account, ready to save. */
interface NewAccount {
  email: string;
  fullName: string;
  passwordHash: string;
}

/** A deactivated account cannot join an organization until the sysadmin reactivates it. */
function accountInactive() {
  return new ConflictException({
    code: 'account_inactive',
    message: 'That account is deactivated: the sysadmin has to reactivate it first.',
  });
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT);
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalStorageService,
  ) {}

  private orderBy(sort?: OrganizationSort): Prisma.OrganizationOrderByWithRelationInput {
    switch (sort) {
      case 'name-asc':
        return { name: 'asc' };
      case 'name-desc':
        return { name: 'desc' };
      case 'datasets-desc':
        return { datasets: { _count: 'desc' } };
      case 'members-desc':
        return { members: { _count: 'desc' } };
      case 'recent':
      default:
        return { createdAt: 'desc' };
    }
  }

  private termWhere(term: string): Prisma.OrganizationWhereInput {
    const t = term.trim();
    return {
      OR: [
        { name: { contains: t, mode: 'insensitive' } },
        { description: { contains: t, mode: 'insensitive' } },
      ],
    };
  }

  async findAll(params: ListOrganizationsParams = {}) {
    const q = (params.q ?? '').trim();
    const terms = (params.terms ?? []).map((t) => t.trim()).filter(Boolean);
    const limit = clampLimit(params.limit);
    const offset = Math.max(params.offset ?? 0, 0);
    const and: Prisma.OrganizationWhereInput[] = [
      ...(q ? [this.termWhere(q)] : []),
      ...terms.map((t) => this.termWhere(t)),
    ];
    const where: Prisma.OrganizationWhereInput = and.length ? { AND: and } : {};

    const [total, items] = await Promise.all([
      this.prisma.organization.count({ where }),
      this.prisma.organization.findMany({
        where,
        orderBy: this.orderBy(params.sort),
        take: limit,
        skip: offset,
        include: { _count: { select: { datasets: true, members: true } } },
      }),
    ]);

    return { total, items };
  }

  findRecent(limit: number) {
    return this.prisma.organization.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { _count: { select: { datasets: true, members: true } } },
    });
  }

  /** One organization. Who its members are is only for them and the sysadmin; everyone else gets the count. */
  async findOne(id: string, viewer?: AuthenticatedUser) {
    const org = await this.prisma.organization.findUnique({
      where: { id },
      include: {
        _count: { select: { datasets: true, members: true } },
        members: {
          include: { user: MEMBER_USER },
          // The role sorts as the enum is declared: ADMIN, EDITOR, MEMBER.
          orderBy: [{ role: 'asc' }, { user: { fullName: 'asc' } }],
        },
      },
    });
    if (!org) {
      throw new NotFoundException({
        code: 'organization_not_found',
        message: 'Organization not found.',
      });
    }
    if (viewer && !viewer.isSysadmin && !org.members.some((member) => member.userId === viewer.id)) {
      const { members: _members, ...publicOrganization } = org;
      return publicOrganization;
    }
    return org;
  }

  /**
   * Creates the organization with its first ADMIN, all or nothing: if it fails, neither the organization nor a new
   * account is left. The first admin is found or created like a person added by email; whoever creates the
   * organization is not made a member unless they name themselves.
   */
  async create(dto: CreateOrganizationDto) {
    return this.retryOnUniqueConflict(async () => {
      const newAccount = await this.prepareAccount(dto.firstAdmin);
      return this.prisma.$transaction(async (tx) => {
        if (await tx.organization.findUnique({ where: { slug: dto.slug }, select: { id: true } })) {
          throw new ConflictException({
            code: 'organization_slug_taken',
            message: 'An organization with that slug already exists.',
          });
        }
        const { userId, accountCreated } = await this.resolveAccount(tx, dto.firstAdmin.email, newAccount);
        const organization = await tx.organization.create({
          data: {
            name: dto.name,
            slug: dto.slug,
            description: dto.description,
            members: { create: { userId, role: OrgRole.ADMIN } },
          },
        });
        return { ...organization, firstAdmin: { userId, accountCreated } };
      });
    });
  }

  async addMember(organizationId: string, dto: AddMemberDto) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
      const user = await tx.user.findUnique({
        where: { id: dto.userId },
        select: { isActive: true, memberships: { where: { organizationId }, select: { id: true } } },
      });
      if (!user) {
        throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
      }
      // A member's role can still change; joining is what an inactive account cannot do.
      if (!user.isActive && user.memberships.length === 0) throw accountInactive();
      if (dto.role !== OrgRole.ADMIN) await this.ensureAdminRemains(tx, organizationId, dto.userId);
      return tx.organizationMember.upsert({
        where: { userId_organizationId: { userId: dto.userId, organizationId } },
        create: { organizationId, userId: dto.userId, role: dto.role },
        update: { role: dto.role },
      });
    });
  }

  /**
   * Adds a person by email. An account that exists is only linked, never changed: it is the same one in all its
   * organizations, so an admin of one cannot touch its name or password. Without an account, one is created.
   */
  async addMemberByEmail(organizationId: string, dto: AddMemberByEmailDto) {
    return this.retryOnUniqueConflict(async () => {
      const newAccount = await this.prepareAccount(dto);
      return this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
        const { userId, accountCreated } = await this.resolveAccount(tx, dto.email, newAccount, async (existingId) => {
          const membership = await tx.organizationMember.findUnique({
            where: { userId_organizationId: { userId: existingId, organizationId } },
            select: { id: true },
          });
          if (membership) {
            throw new ConflictException({
              code: 'already_member',
              message: 'That person already belongs to the organization.',
            });
          }
        });
        const member = await tx.organizationMember.create({
          data: { organizationId, userId, role: dto.role },
          include: { user: MEMBER_USER },
        });
        return { ...member, accountCreated };
      });
    });
  }

  /**
   * Runs `operation` once more if a unique value was taken by another request in between (an account for the same
   * email, or the same slug): the second time it finds what the other one created.
   */
  private async retryOnUniqueConflict<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return operation();
      throw error;
    }
  }

  /** The account to create if the email has none and the details came. Hashed before any transaction takes a lock. */
  private async prepareAccount({ email, fullName, password }: PersonDto): Promise<NewAccount | null> {
    if (!fullName || !password || (await this.findAccountId(this.prisma, email)) !== null) return null;
    return { email, fullName, passwordHash: await bcrypt.hash(password, SALT_ROUNDS) };
  }

  /**
   * The account of that email, created from `newAccount` if it has none. An existing account is never changed: it is
   * the same one in all its organizations. `checkExisting` can still reject it.
   */
  private async resolveAccount(
    tx: Prisma.TransactionClient,
    email: string,
    newAccount: NewAccount | null,
    checkExisting?: (userId: string) => Promise<void>,
  ): Promise<{ userId: string; accountCreated: boolean }> {
    const existingId = await this.findAccountId(tx, email);
    if (existingId !== null) {
      await checkExisting?.(existingId);
      const { isActive } = await tx.user.findUniqueOrThrow({ where: { id: existingId }, select: { isActive: true } });
      if (!isActive) throw accountInactive();
      return { userId: existingId, accountCreated: false };
    }
    if (!newAccount) {
      throw new BadRequestException({
        code: 'new_account_details_required',
        message: 'No account has that email: send fullName and password to create it.',
      });
    }
    const { id } = await tx.user.create({ data: newAccount, select: { id: true } });
    return { userId: id, accountCreated: true };
  }

  /**
   * The account with that email, whatever its case: `Ana@…` and `ana@…` are the same person, and creating a second
   * account would split them in two. The exact spelling wins if both exist.
   */
  private async findAccountId(db: Prisma.TransactionClient, email: string): Promise<string | null> {
    const similar = await db.user.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true },
    });
    // The database compares with ILIKE, where `_` in an email matches any character.
    const same = similar.filter((user) => user.email.toLowerCase() === email.toLowerCase());
    return (same.find((user) => user.email === email) ?? same[0])?.id ?? null;
  }

  async removeMember(organizationId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
      await this.ensureAdminRemains(tx, organizationId, userId);
      return tx.organizationMember.delete({ where: { userId_organizationId: { userId, organizationId } } });
    });
  }

  /** Only active accounts count: a deactivated admin cannot manage the organization. */
  private async ensureAdminRemains(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    const member = await tx.organizationMember.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, user: { select: { isActive: true } } },
    });
    const activeAdmins = { organizationId, role: OrgRole.ADMIN, user: { isActive: true } };
    if (member?.role === OrgRole.ADMIN && member.user.isActive && (await tx.organizationMember.count({ where: activeAdmins })) <= 1) {
      throw new ConflictException({ code: 'last_admin', message: 'The organization must have at least one admin.' });
    }
  }

  async remove(organizationId: string): Promise<void> {
    await this.findOne(organizationId);

    const [datasets, analyses] = await Promise.all([
      this.prisma.dataset.findMany({ where: { organizationId }, select: { id: true } }),
      this.prisma.analysis.findMany({ where: { dataset: { organizationId } }, select: { resultStorageKey: true } }),
    ]);

    await this.prisma.organization.delete({ where: { id: organizationId } });

    await Promise.all([
      ...datasets.map((d) => this.storage.removeDir(d.id)),
      ...analyses.filter((a) => a.resultStorageKey).map((a) => this.storage.remove(a.resultStorageKey!)),
    ]);
  }
}
