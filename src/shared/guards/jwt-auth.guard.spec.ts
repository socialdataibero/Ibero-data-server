import { Controller, ExecutionContext, Get } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { AllowTemporaryPassword } from '../decorators/allow-temporary-password.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

@Controller()
class Routes {
  @Get('me')
  @AllowTemporaryPassword()
  me() {}

  @Get('datasets')
  datasets() {}
}

function contextFor(handler: keyof Routes, mustChangePassword: boolean): ExecutionContext {
  const request = { user: { id: 'u1', mustChangePassword } };
  return {
    getHandler: () => Routes.prototype[handler],
    getClass: () => Routes,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

describe('JwtAuthGuard and temporary passwords', () => {
  // The token itself is checked by passport; here it is taken as valid.
  beforeEach(() => {
    vi.spyOn(AuthGuard('jwt').prototype, 'canActivate').mockResolvedValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  const guard = new JwtAuthGuard(new Reflector());

  it('only lets a temporary password reach the routes marked for it', async () => {
    await expect(guard.canActivate(contextFor('me', true))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('datasets', true))).rejects.toMatchObject({
      status: 403,
      response: { code: 'password_change_required' },
    });
  });

  it('lets an own password reach every route', async () => {
    await expect(guard.canActivate(contextFor('datasets', false))).resolves.toBe(true);
  });
});
