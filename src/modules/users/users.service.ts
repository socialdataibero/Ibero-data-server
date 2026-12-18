import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrgRole, Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService, SALT_ROUNDS } from '../auth/auth.service.js';
import type { AccountSort, ListAccountsDto } from './dto/list-accounts.dto.js';

const PROFILE_SELECT = {
  id: true,
  email: true,
  fullName: true,
  isSysadmin: true,
  mustChangePassword: true,
  createdAt: true,
} as const;

/** What the sysadmin sees of an account: never its password or hash. */
const ACCOUNT_SELECT = {
  ...PROFILE_SELECT,
  isActive: true,
  memberships: {
    select: { role: true, organization: { select: { id: true, name: true } } },
    orderBy: { organization: { name: 'asc' } },
  },
} as const satisfies Prisma.UserSelect;

const DEFAULT_LIMIT = 50;

/** Each order ends on the email, which is unique, so pages never repeat or skip an account. */
const ACCOUNT_ORDER: Record<AccountSort, Prisma.UserOrderByWithRelationInput[]> = {
  'name-asc': [{ fullName: 'asc' }, { email: 'asc' }],
  'name-desc': [{ fullName: 'desc' }, { email: 'desc' }],
  recent: [{ createdAt: 'desc' }, { email: 'asc' }],
  'organizations-desc': [{ memberships: { _count: 'desc' } }, { fullName: 'asc' }, { email: 'asc' }],
};

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
  ) {}

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: PROFILE_SELECT });
    if (!user) {
      throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
    }
    return user;
  }

  updateProfile(id: string, fullName: string) {
    return this.prisma.user.update({ where: { id }, data: { fullName }, select: PROFILE_SELECT });
  }

  async changePassword(id: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
    }
    // 400, not 401: the session is valid, only the typed password is wrong.
    if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
      throw new BadRequestException({ code: 'wrong_current_password', message: 'The current password is incorrect.' });
    }
    // Above all for a temporary password: keeping it would leave the account open to whoever wrote it.
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      throw new BadRequestException({ code: 'same_password', message: 'The new password must be different from the current one.' });
    }
    const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    // Bumping tokenVersion signs out every other session (SDI-133); this one gets a fresh token.
    const updated = await this.prisma.user.update({
      where: { id },
      data: { passwordHash, tokenVersion: { increment: 1 }, mustChangePassword: false },
    });
    return this.authService.buildToken(updated.id, updated.email, updated.isSysadmin, updated.tokenVersion);
  }

  /**
   * Every account (by name unless `sort` says otherwise), with its organizations and role in each. For the
   * sysadmin. `role` and `organizationId` look at one membership: with both, the account has one of those roles in
   * one of those organizations.
   */
  async listAccounts({
    q,
    status,
    role,
    organizationId,
    mustChangePassword,
    sort = 'name-asc',
    limit = DEFAULT_LIMIT,
    offset = 0,
  }: ListAccountsDto) {
    const membership: Prisma.OrganizationMemberWhereInput = {
      ...(role?.length ? { role: { in: role } } : {}),
      ...(organizationId?.length ? { organizationId: { in: organizationId } } : {}),
    };
    const where: Prisma.UserWhereInput = {
      ...(q
        ? {
            OR: [
              { fullName: { contains: q, mode: 'insensitive' } },
              { email: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(status ? { isActive: status === 'active' } : {}),
      ...(mustChangePassword !== undefined ? { mustChangePassword } : {}),
      ...(Object.keys(membership).length ? { memberships: { some: membership } } : {}),
    };
    const [total, items] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        select: ACCOUNT_SELECT,
        orderBy: ACCOUNT_ORDER[sort],
        take: limit,
        skip: offset,
      }),
    ]);
    return { total, items };
  }

  /**
   * Deactivates or reactivates an account. Deactivating closes all its sessions, and they stay closed after a
   * reactivation. It is refused when the account is the only active admin of an organization: someone has to be
   * named first, or the organization would be left with nobody to manage it.
   */
  async setActive(actorId: string, userId: string, isActive: boolean) {
    this.assertNotOwnAccount(actorId, userId);
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { isActive: true } });
      if (!user) {
        throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
      }
      if (user.isActive === isActive) {
        return tx.user.findUniqueOrThrow({ where: { id: userId }, select: ACCOUNT_SELECT });
      }
      if (!isActive) await this.ensureNotLastAdmin(tx, userId);
      return tx.user.update({
        where: { id: userId },
        data: isActive ? { isActive } : { isActive, tokenVersion: { increment: 1 } },
        select: ACCOUNT_SELECT,
      });
    });
  }

  /**
   * Sets a temporary password the sysadmin hands over, and closes all the sessions of the account. The person has to
   * choose their own when they log in.
   */
  async resetPassword(actorId: string, userId: string, password: string) {
    this.assertNotOwnAccount(actorId, userId);
    if (!(await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'user_not_found', message: 'User not found.' });
    }
    const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
    return this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, tokenVersion: { increment: 1 }, mustChangePassword: true },
      select: ACCOUNT_SELECT,
    });
  }

  /** The sysadmin changes their own password in their profile, and cannot lock themselves out. */
  private assertNotOwnAccount(actorId: string, userId: string) {
    if (actorId === userId) {
      throw new BadRequestException({
        code: 'own_account',
        message: 'You cannot deactivate or reset your own account; change your password in your profile.',
      });
    }
  }

  /**
   * Refuses when the account is the only active admin of an organization, naming them all. Locks those
   * organizations like the changes of members do, so a demotion at the same time cannot leave one without admins.
   */
  private async ensureNotLastAdmin(tx: Prisma.TransactionClient, userId: string) {
    const adminOf = await tx.organizationMember.findMany({
      where: { userId, role: OrgRole.ADMIN },
      select: { organizationId: true },
      orderBy: { organizationId: 'asc' },
    });
    if (adminOf.length === 0) return;
    const ids = adminOf.map(({ organizationId }) => organizationId);
    await tx.$queryRaw`SELECT id FROM organizations WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    const organizations = await tx.organization.findMany({
      where: {
        id: { in: ids },
        members: { none: { role: OrgRole.ADMIN, userId: { not: userId }, user: { isActive: true } } },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    if (organizations.length > 0) {
      throw new ConflictException({
        code: 'account_is_last_admin',
        message: `This account is the only active admin of: ${organizations.map(({ name }) => name).join(', ')}. Name another admin first.`,
        params: { organizations },
      });
    }
  }

  findMemberships(userId: string) {
    return this.prisma.organizationMember.findMany({
      where: { userId },
      include: { organization: true },
    });
  }
}
