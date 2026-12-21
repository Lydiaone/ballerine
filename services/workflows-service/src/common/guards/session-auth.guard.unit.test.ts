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
      // As Passport's own: true whenever anything set req.user, the admin key's middleware too.
      getRequest: () => ({
        isAuthenticated(this: { user?: unknown }) {
          return !!this.user;
        },
        ...request,
      }),
    }),
  } as never);

describe('SessionAuthGuard', () => {
  const admin = { user: { type: 'admin', projectIds: ['*'] } };

  const signedIn = {
    user: { type: 'user', user: { id: 'user-1' } },
    session: { passport: { user: { user: { id: 'user-1' } } } },
  };

  it('lets a logged-in user in', () => {
    expect(check(signedIn)).toBe(true);
  });

  it('refuses a user without a session behind it', () => {
    expect(() => check({ user: signedIn.user })).toThrow(UnauthorizedException);
    expect(() => check({ ...signedIn, user: { ...signedIn.user, type: 'admin' } })).toThrow(
      UnauthorizedException,
    );
  });

  it('lets a customer with an API key in', () => {
    expect(check({ user: { type: 'customer', customer: { id: 'customer-1' } } })).toBe(true);
  });

  it('refuses a request without a login', () => {
    expect(() => check({})).toThrow(UnauthorizedException);
  });

  it('refuses the admin key on a route that is not marked for it', () => {
    expect(() => check(admin)).toThrow(UnauthorizedException);
    // Also with a reviewer's cookie sent along: the key's identity replaced the reviewer's.
    expect(() => check({ ...admin, session: signedIn.session })).toThrow(UnauthorizedException);
  });

  it('takes the admin key on a route marked for it', () => {
    expect(check(admin, Routes.prototype.createCustomer)).toBe(true);
  });

  it('takes the admin key on every route of a controller marked for it', () => {
    expect(check(admin, AdminRoutes.prototype.users, AdminRoutes)).toBe(true);
  });
});
