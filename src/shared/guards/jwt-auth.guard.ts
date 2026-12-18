import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { ALLOW_TEMPORARY_PASSWORD_KEY } from '../decorators/allow-temporary-password.decorator.js';
import type { AuthenticatedUser } from '../../modules/auth/jwt-payload.interface.js';

/**
 * A valid session. Someone who logged in with a temporary password (written by whoever created or reset the account)
 * only gets the routes marked `@AllowTemporaryPassword()` until they choose their own.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!(await (super.canActivate(context) as Promise<boolean>))) return false;
    const user: AuthenticatedUser | undefined = context.switchToHttp().getRequest().user;
    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_TEMPORARY_PASSWORD_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (user?.mustChangePassword && !allowed) {
      throw new ForbiddenException({
        code: 'password_change_required',
        message: 'You logged in with a temporary password: choose your own before doing anything else.',
      });
    }
    return true;
  }
}
