import { ExecutionContext, UnauthorizedException } from '@nestjs/common';

import { CustomerAuthGuard } from './customer-auth.guard';

const API_KEY = 'the-api-key-that-was-tried';

const contextOf = (request: Record<string, unknown>) =>
  ({
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext);

describe('CustomerAuthGuard', () => {
  it('lets a customer through', () => {
    const guard = new CustomerAuthGuard({ error: jest.fn() } as never);

    expect(guard.canActivate(contextOf({ user: { type: 'customer' } }))).toBe(true);
  });

  it('rejects anyone else without logging the API key or the request body', () => {
    const logger = { error: jest.fn() };
    const guard = new CustomerAuthGuard(logger as never);
    const request = {
      user: undefined,
      ip: '203.0.113.7',
      path: '/api/v1/external/workflows/run',
      url: `/api/v1/external/workflows/run?key=${API_KEY}`,
      method: 'POST',
      headers: { authorization: `Bearer ${API_KEY}`, 'user-agent': 'test' },
      body: { firstName: 'Jane', nationalId: '12345678' },
      query: { key: API_KEY },
      params: {},
    };

    expect(() => guard.canActivate(contextOf(request))).toThrow(UnauthorizedException);

    const logged = JSON.stringify(logger.error.mock.calls);

    expect(logged).toContain('/api/v1/external/workflows/run');
    expect(logged).not.toContain(API_KEY);
    expect(logged).not.toContain('12345678');
    expect(logged).not.toContain('Jane');
  });
});
