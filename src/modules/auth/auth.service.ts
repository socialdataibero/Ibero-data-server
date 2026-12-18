import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { AuthenticatedUser, JwtPayload } from './jwt-payload.interface.js';
import { findAccountId } from './find-account.js';

export const SALT_ROUNDS = 12;
const DUMMY_HASH = '$2b$12$2Mqj0tgyLUWkRtPmnz.fruwHEDL1hRK64pKNYdB7VqI5dwy4CMZ1O';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    if ((await findAccountId(this.prisma, dto.email)) !== null) {
      throw new ConflictException({
        code: 'email_already_registered',
        message: 'A user with that email already exists.',
      });
    }

    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    // Returns the new account, not a token: the caller is the sysadmin, who stays signed in as themselves. The sysadmin
    // wrote the password, so the person chooses their own when they first log in.
    return this.prisma.user.create({
      data: { email: dto.email, passwordHash, fullName: dto.fullName, mustChangePassword: true },
      select: { id: true, email: true, fullName: true, isSysadmin: true },
    });
  }

  async login(dto: LoginDto) {
    // Any case of the email: `Ana@…` logs in as `ana@…`.
    const id = await findAccountId(this.prisma, dto.email.trim());
    const user = id === null ? null : await this.prisma.user.findUnique({ where: { id } });
    const valid = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.isActive || !valid) {
      throw new UnauthorizedException({ code: 'invalid_credentials', message: 'Invalid email or password.' });
    }

    return this.buildToken(user.id, user.email, user.isSysadmin, user.tokenVersion);
  }

  async validateUser(payload: JwtPayload): Promise<AuthenticatedUser | null> {
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive || (payload.ver ?? 0) !== user.tokenVersion) {
      return null;
    }
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isSysadmin: user.isSysadmin,
      tokenVersion: user.tokenVersion,
      mustChangePassword: user.mustChangePassword,
    };
  }

  buildToken(userId: string, email: string, isSysadmin: boolean, tokenVersion: number) {
    const payload: JwtPayload = { sub: userId, email, isSysadmin, ver: tokenVersion };
    return { accessToken: this.jwtService.sign(payload) };
  }
}
