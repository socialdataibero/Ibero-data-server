import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants.js';
import { Reflector } from '@nestjs/core';
import { SysadminGuard } from '../../shared/guards/sysadmin.guard.js';
import { OrganizationsController } from './organizations.controller.js';

type Route = 'create' | 'remove';

function contextFor(route: Route, user: { isSysadmin: boolean }): ExecutionContext {
  return {
    getHandler: () => OrganizationsController.prototype[route],
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe.each<Route>(['create', 'remove'])('OrganizationsController.%s', (route) => {
  const guard = new SysadminGuard(new Reflector());

  it('is protected by the sysadmin guard', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, OrganizationsController.prototype[route]);
    expect(guards).toContain(SysadminGuard);
  });

  it('lets the sysadmin in', () => {
    expect(guard.canActivate(contextFor(route, { isSysadmin: true }))).toBe(true);
  });

  it('rejects any other user', () => {
    expect(() => guard.canActivate(contextFor(route, { isSysadmin: false }))).toThrow(ForbiddenException);
  });
});
