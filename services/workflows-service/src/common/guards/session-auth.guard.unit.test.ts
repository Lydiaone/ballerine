import { UnauthorizedException, UseGuards } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { AdminAuthGuard } from './admin-auth.guard';
import { SessionAuthGuard } from './session-auth.guard';

class Routes {
  cases() {
    return undefined;
  }

  @UseGuards(AdminAuthGuard)
  createCustomer() {
    return undefined;
  }
}

@UseGuards(AdminAuthGuard)
class AdminRoutes {
  users() {
    return undefined;
  }
}

const check = (
  request: Record<string, unknown>,
  handler: () => undefined = Routes.prototype.cases,
  controller: unknown = Routes,
) =>
  new SessionAuthGuard(new Reflector(), { set: jest.fn() } as never).canActivate({
    getHandler: () => handler,
    getClass: () => controller,
    switchToHttp: () => ({
      getRequest: () => ({ isAuthenticated: () => false, ...request }),
    }),
  } as never);

describe('SessionAuthGuard', () => {
  const admin = { user: { type: 'admin', projectIds: ['*'] } };

  it('lets a logged-in user in', () => {
    expect(check({ isAuthenticated: () => true, user: { user: { id: 'user-1' } } })).toBe(true);
  });

  it('lets a customer with an API key in', () => {
    expect(check({ user: { type: 'customer', customer: { id: 'customer-1' } } })).toBe(true);
  });

  it('refuses a request without a login', () => {
    expect(() => check({})).toThrow(UnauthorizedException);
  });

  it('refuses the admin key on a route that is not marked for it', () => {
    expect(() => check(admin)).toThrow(UnauthorizedException);
  });

  it('takes the admin key on a route marked for it', () => {
    expect(check(admin, Routes.prototype.createCustomer)).toBe(true);
  });

  it('takes the admin key on every route of a controller marked for it', () => {
    expect(check(admin, AdminRoutes.prototype.users, AdminRoutes)).toBe(true);
  });
});
