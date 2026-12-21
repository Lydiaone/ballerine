import { UnauthorizedException } from '@nestjs/common';
import { mock } from 'jest-mock-extended';
import type { Request } from 'express';
import { AuthService } from '../auth.service';
import { LocalStrategy } from './local.strategy';
import { TEST_USER } from '../tests/constants';

describe('Testing the localStrategyBase.validate()', () => {
  const TEST_PASSWORD = 'gabay';
  const authService = mock<AuthService>();
  const localStrategy = new LocalStrategy(authService);
  const request = (body: Record<string, unknown> = {}) =>
    ({ body, ip: '203.0.113.9' } as unknown as Request);

  beforeEach(() => {
    authService.authenticateUserByPassword.mockReset();
  });

  it('passes the code and the address, and returns the user', async () => {
    authService.authenticateUserByPassword.mockResolvedValue(TEST_USER as any);

    const result = await localStrategy.validate(
      request({ code: ' 123456 ' }),
      TEST_USER.email,
      TEST_PASSWORD,
    );

    expect(result).toBe(TEST_USER);
    expect(authService.authenticateUserByPassword).toHaveBeenCalledWith(
      TEST_USER.email,
      TEST_PASSWORD,
      { code: '123456', address: '203.0.113.9' },
    );
  });

  it('passes no code when the body has none, or not as text', async () => {
    authService.authenticateUserByPassword.mockResolvedValue(TEST_USER as any);

    for (const body of [{}, { code: '' }, { code: 123456 }, { code: ['123456'] }]) {
      await localStrategy.validate(request(body), TEST_USER.email, TEST_PASSWORD);
    }

    for (const call of authService.authenticateUserByPassword.mock.calls) {
      expect(call[2]).toEqual({ code: undefined, address: '203.0.113.9' });
    }
  });

  it('should throw error if there is not valid user', async () => {
    authService.authenticateUserByPassword.mockResolvedValue(null);

    await expect(
      localStrategy.validate(request(), 'noUsername', TEST_PASSWORD),
    ).rejects.toThrowError(UnauthorizedException);
  });
});
