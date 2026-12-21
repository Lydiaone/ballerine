import { randomBytes } from 'node:crypto';
import { openTwoFactorSecret, sealTwoFactorSecret } from './two-factor-secret';
import { assertSignInSafe, isProtectedEnvironment, isTwoFactorRequired } from './sign-in-policy';

const withKey = { FILE_ENCRYPTION_KEYS: `k1:${randomBytes(32).toString('base64')}` };
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describe('two-factor secret', () => {
  it('is encrypted and read back for its own account only', () => {
    const stored = sealTwoFactorSecret('user-1', SECRET, withKey);

    expect(stored).not.toContain(SECRET);
    expect(Buffer.from(stored, 'base64').toString('latin1')).not.toContain(SECRET);
    expect(openTwoFactorSecret('user-1', stored, withKey)).toBe(SECRET);
    expect(() => openTwoFactorSecret('user-2', stored, withKey)).toThrow('could not be read');
  });

  it('is refused under another key, without naming a key', () => {
    const stored = sealTwoFactorSecret('user-1', SECRET, withKey);
    const otherKey = { FILE_ENCRYPTION_KEYS: `k1:${randomBytes(32).toString('base64')}` };

    expect(() => openTwoFactorSecret('user-1', stored, otherKey)).toThrow(
      /^A two-factor secret could not be read/,
    );
  });

  it('is kept as it is without a key, and refused once a key is set', () => {
    const stored = sealTwoFactorSecret('user-1', SECRET, {});

    expect(openTwoFactorSecret('user-1', stored, {})).toBe(SECRET);
    expect(() => openTwoFactorSecret('user-1', stored, withKey)).toThrow('could not be read');
  });
});

describe('sign-in policy', () => {
  it('requires two factors unless the flag is exactly "true"', () => {
    expect(isTwoFactorRequired({})).toBe(true);
    expect(isTwoFactorRequired({ ALLOW_LOGIN_WITHOUT_TWO_FACTOR: '1' })).toBe(true);
    expect(isTwoFactorRequired({ ALLOW_LOGIN_WITHOUT_TWO_FACTOR: 'true' })).toBe(false);
  });

  it('refuses the flag where real data is', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    for (const name of ['production', 'staging', 'sandbox', ' production ']) {
      expect(isProtectedEnvironment({ ENVIRONMENT_NAME: name })).toBe(true);
      expect(() =>
        assertSignInSafe({ ENVIRONMENT_NAME: name, ALLOW_LOGIN_WITHOUT_TWO_FACTOR: 'true' }),
      ).toThrow('ALLOW_LOGIN_WITHOUT_TWO_FACTOR');
      expect(() => assertSignInSafe({ ENVIRONMENT_NAME: name })).not.toThrow();
    }

    for (const name of ['local', 'development', 'test', undefined]) {
      expect(isProtectedEnvironment({ ENVIRONMENT_NAME: name })).toBe(false);
      expect(() =>
        assertSignInSafe({ ENVIRONMENT_NAME: name, ALLOW_LOGIN_WITHOUT_TWO_FACTOR: 'true' }),
      ).not.toThrow();
    }

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
