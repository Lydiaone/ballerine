import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'node:crypto';

import { env } from '@/env';
import { VerifyUnifiedApiSignatureGuard } from './verify-unified-api-signature.guard';

const BODY = { state: 'approved' };

const sign = (key: string) =>
  createHmac('sha256', key)
    .update(Buffer.from(JSON.stringify(BODY), 'utf8'))
    .digest('hex');

const request = (signature: string) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({
        body: BODY,
        headers: { 'x-hmac-signature': signature },
      }),
    }),
  } as unknown as ExecutionContext);

describe('VerifyUnifiedApiSignatureGuard', () => {
  const original = env.UNIFIED_API_SHARED_SECRET;
  const guard = new VerifyUnifiedApiSignatureGuard();
  const setSecret = (secret: string | undefined) => {
    (env as { UNIFIED_API_SHARED_SECRET?: string }).UNIFIED_API_SHARED_SECRET = secret;
  };

  afterEach(() => setSecret(original));

  it.each([undefined, '', 'shared-secret-key'])(
    'refuses every request when the secret is %p, even one signed with it',
    secret => {
      setSecret(secret);

      expect(() => guard.canActivate(request(sign(secret ?? '')))).toThrow(UnauthorizedException);
    },
  );

  it('accepts a request signed with a real secret and refuses any other signature', () => {
    const secret = 'f'.repeat(48);

    setSecret(secret);

    expect(guard.canActivate(request(sign(secret)))).toBe(true);
    expect(guard.canActivate(request(sign(secret).toUpperCase()))).toBe(true);
    expect(() => guard.canActivate(request(sign('another-secret')))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(request(''))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(request('not-hex'))).toThrow(UnauthorizedException);
  });
});
