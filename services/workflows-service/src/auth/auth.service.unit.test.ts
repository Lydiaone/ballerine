import { randomBytes } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService, TooManySignInsException } from './auth.service';
import { generateTotpSecret, fromBase32, totpCode, totpStepAt } from './two-factor/totp';
import { sealTwoFactorSecret } from './two-factor/two-factor-secret';

const PASSWORD = 'correct horse battery staple';
const KEY = `k1:${randomBytes(32).toString('base64')}`;

type TUserRow = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  roles: string[];
  status: 'Active' | 'Blocked' | 'Deleted';
  password: string;
  twoFactorSecret: string | null;
  twoFactorLastStep: number | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  sessionVersion: number;
};

// The few Prisma calls the service makes, on one table in memory.
const makePrisma = (rows: TUserRow[]) => {
  const byId = (id: string) => rows.find(row => row.id === id)!;
  const apply = (row: TUserRow, data: Record<string, any>) => {
    for (const [field, value] of Object.entries(data)) {
      (row as any)[field] =
        value && typeof value === 'object' && 'increment' in value
          ? (row as any)[field] + value.increment
          : value;
    }

    return row;
  };

  return {
    user: {
      findUnique: jest.fn(async ({ where }: any) => {
        const row = rows.find(candidate => candidate.email === where.email);

        return row ? { ...row } : null;
      }),
      update: jest.fn(async ({ where, data }: any) => ({ ...apply(byId(where.id), data) })),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const row = byId(where.id);
        const lastStepOk =
          !where.OR ||
          row.twoFactorLastStep === null ||
          row.twoFactorLastStep < where.OR[1].twoFactorLastStep.lt;

        if (!lastStepOk) return { count: 0 };

        apply(row, data);

        return { count: 1 };
      }),
    },
  };
};

const passwordService = {
  compare: jest.fn(async (given: string, stored: string) => stored === `hash:${given}`),
  hash: jest.fn(async (value: string) => `hash:${value}`),
};

const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

const makeUser = (overrides: Partial<TUserRow> = {}): TUserRow => ({
  id: 'user-1',
  email: 'reviewer@example.com',
  firstName: 'Re',
  lastName: 'Viewer',
  roles: ['user'],
  status: 'Active',
  password: `hash:${PASSWORD}`,
  twoFactorSecret: null,
  twoFactorLastStep: null,
  failedLoginCount: 0,
  lockedUntil: null,
  sessionVersion: 3,
  ...overrides,
});

const setUp = (rows: TUserRow[]) => {
  const prisma = makePrisma(rows);
  const service = new AuthService({} as any, passwordService as any, prisma as any, logger as any);

  return { service, prisma };
};

describe('AuthService.authenticateUserByPassword', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.FILE_ENCRYPTION_KEYS = KEY;
    delete process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR;
    jest.clearAllMocks();
  });

  afterAll(() => {
    process.env = savedEnv;
  });

  describe('with two-factor sign-in set up', () => {
    const secret = generateTotpSecret();
    const codeNow = (offset = 0) => totpCode(fromBase32(secret), totpStepAt(Date.now()) + offset);
    const userWithTwoFactor = () =>
      makeUser({ twoFactorSecret: sealTwoFactorSecret('user-1', secret) });

    it('signs in with the code apart, or after the password', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);

      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code: codeNow(-1) }),
      ).resolves.toEqual({
        id: 'user-1',
        email: row.email,
        firstName: 'Re',
        lastName: 'Viewer',
        roles: ['user'],
        sessionVersion: 3,
      });
      await expect(
        service.authenticateUserByPassword(row.email, `${PASSWORD}${codeNow()}`),
      ).resolves.toMatchObject({ id: 'user-1' });
      expect(row.twoFactorLastStep).toBe(totpStepAt(Date.now()));
      expect(row.failedLoginCount).toBe(0);
    });

    it('takes a code once', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);
      const code = codeNow();

      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code }),
      ).resolves.not.toBeNull();
      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code }),
      ).resolves.toBeNull();
      expect(row.failedLoginCount).toBe(1);
    });

    it('lets one of two sign-ins with the same code in', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);
      const code = codeNow();

      const results = await Promise.all([
        service.authenticateUserByPassword(row.email, PASSWORD, { code }),
        service.authenticateUserByPassword(row.email, PASSWORD, { code }),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it('refuses a wrong, missing or old code, and the password alone', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);
      const wrong = String((Number(codeNow()) + 1) % 1_000_000).padStart(6, '0');

      for (const attempt of [
        { password: PASSWORD, code: wrong },
        { password: PASSWORD, code: codeNow(-3) },
        { password: PASSWORD, code: '' },
        { password: PASSWORD },
        { password: `${PASSWORD}${wrong}` },
      ]) {
        await expect(
          service.authenticateUserByPassword(row.email, attempt.password, {
            code: attempt.code,
          }),
        ).resolves.toBeNull();
      }

      expect(row.failedLoginCount).toBe(5);
      expect(row.twoFactorLastStep).toBeNull();
    });

    it('refuses a right code with a wrong password', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);

      await expect(
        service.authenticateUserByPassword(row.email, `wrong${codeNow()}`),
      ).resolves.toBeNull();
      expect(row.twoFactorLastStep).toBeNull();
    });

    it('refuses, and says why in the log, when the secret cannot be read', async () => {
      const row = makeUser({ twoFactorSecret: sealTwoFactorSecret('user-2', secret) });
      const { service } = setUp([row]);

      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code: codeNow() }),
      ).resolves.toBeNull();
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('reviewer.ts reset'), {
        userId: 'user-1',
        address: undefined,
      });
    });

    it('locks the account after five wrong codes, and refuses even a right one', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);

      for (let attempt = 0; attempt < 5; attempt++) {
        await expect(
          service.authenticateUserByPassword(row.email, PASSWORD, { code: '000000' }),
        ).resolves.toBeNull();
      }

      expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code: codeNow() }),
      ).rejects.toThrow(TooManySignInsException);
      expect(passwordService.compare).toHaveBeenCalledTimes(5);

      row.lockedUntil = new Date(Date.now() - 1);
      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code: codeNow() }),
      ).resolves.not.toBeNull();
      expect(row).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
    });

    it('does not lock the account for wrong passwords: that would let anyone lock it', async () => {
      const row = userWithTwoFactor();
      const { service } = setUp([row]);

      for (let attempt = 0; attempt < 10; attempt++) {
        await expect(
          service.authenticateUserByPassword(row.email, 'wrong', { code: codeNow() }),
        ).resolves.toBeNull();
      }

      expect(row).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
      await expect(
        service.authenticateUserByPassword(row.email, PASSWORD, { code: codeNow() }),
      ).resolves.not.toBeNull();
    });
  });

  it('refuses an account without two-factor sign-in, unless allowed', async () => {
    const row = makeUser();
    const { service } = setUp([row]);

    await expect(service.authenticateUserByPassword(row.email, PASSWORD)).rejects.toThrow(
      UnauthorizedException,
    );
    expect(row.failedLoginCount).toBe(0);

    process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR = 'true';
    await expect(service.authenticateUserByPassword(row.email, PASSWORD)).resolves.toMatchObject({
      id: 'user-1',
    });
  });

  it('refuses an inactive account with the right password', async () => {
    process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR = 'true';
    const row = makeUser({ status: 'Blocked' });
    const { service } = setUp([row]);

    await expect(service.authenticateUserByPassword(row.email, PASSWORD)).rejects.toThrow(
      'Unauthorized',
    );
  });

  it('answers an unknown email like a wrong password, after comparing a hash', async () => {
    const { service } = setUp([makeUser()]);

    await expect(
      service.authenticateUserByPassword('nobody@example.com', PASSWORD),
    ).resolves.toBeNull();
    expect(passwordService.compare).toHaveBeenCalledTimes(1);
    expect(passwordService.compare.mock.calls[0]![1]).toMatch(/^hash:[0-9a-f]{64}$/);
  });

  it('blocks an address after twenty failures, across accounts', async () => {
    process.env.ALLOW_LOGIN_WITHOUT_TWO_FACTOR = 'true';
    const rows = Array.from({ length: 5 }, (_, index) =>
      makeUser({ id: `user-${index}`, email: `r${index}@example.com` }),
    );
    const { service } = setUp(rows);

    for (let attempt = 0; attempt < 20; attempt++) {
      await service.authenticateUserByPassword(`r${attempt % 5}@example.com`, 'wrong', {
        address: '198.51.100.7',
      });
    }

    await expect(
      service.authenticateUserByPassword('r0@example.com', PASSWORD, { address: '198.51.100.7' }),
    ).rejects.toThrow(TooManySignInsException);
    await expect(
      service.authenticateUserByPassword('r0@example.com', 'wrong', { address: '198.51.100.8' }),
    ).resolves.toBeNull();
  });
});

describe('AuthService.authenticateUserById', () => {
  const userService = { getByIdUnscoped: jest.fn() };
  const service = new AuthService(userService as any, {} as any, {} as any, logger as any);

  it('gives the session version, and refuses a locked or inactive account', async () => {
    userService.getByIdUnscoped.mockResolvedValueOnce(makeUser());
    await expect(service.authenticateUserById('user-1')).resolves.toMatchObject({
      sessionVersion: 3,
    });

    userService.getByIdUnscoped.mockResolvedValueOnce(
      makeUser({ lockedUntil: new Date(Date.now() + 60_000) }),
    );
    await expect(service.authenticateUserById('user-1')).rejects.toThrow(TooManySignInsException);

    userService.getByIdUnscoped.mockResolvedValueOnce(makeUser({ status: 'Blocked' }));
    await expect(service.authenticateUserById('user-1')).rejects.toThrow('Unauthorized');
  });
});
