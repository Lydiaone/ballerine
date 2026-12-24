import { getApiKeyId } from '@/common/decorators/current-api-key-id.decorator';

import { AuthKeyMiddleware } from './auth-key.middleware';

const VERIFICATIONS = '/api/v1/external/verifications/case-1/details';

const setup = (found: unknown) => {
  const apiKeyService = { find: jest.fn().mockResolvedValue(found) };
  const cls = { set: jest.fn() };
  const middleware = new AuthKeyMiddleware(apiKeyService as never, cls as never);
  const run = async (originalUrl: string, authorization?: string) => {
    const request = { originalUrl, headers: { authorization } } as never as {
      user?: Record<string, unknown>;
    };
    const next = jest.fn();

    await middleware.use(request as never, {} as never, next);

    return { request, next };
  };

  return { apiKeyService, run };
};

const stored = {
  id: 'key-1',
  hashedKey: 'hash',
  customer: { id: 'customer-1', name: 'product', projects: [{ id: 'project-1' }] },
};

describe('AuthKeyMiddleware', () => {
  it('lets a request with a known key in as the customer, and notes which key it was', async () => {
    const { run } = setup(stored);
    const { request, next } = await run(VERIFICATIONS, 'Bearer the-key');

    expect(request.user).toMatchObject({
      type: 'customer',
      projectIds: ['project-1'],
      apiKeyId: 'key-1',
    });
    expect(getApiKeyId(request.user)).toBe('key-1');
    // The key itself and its hash stay out of what the request carries on.
    expect(JSON.stringify(request.user)).not.toMatch(/the-key|hash/);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('lets a request with an unknown or expired key go on as one without a key', async () => {
    const { run } = setup(null);
    const { request, next } = await run(VERIFICATIONS, 'Bearer the-key');

    expect(request.user).toBeUndefined();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not look a key up where a key does not count', async () => {
    const { run, apiKeyService } = setup(stored);
    const { request } = await run('/api/v1/internal/workflows', 'Bearer the-key');

    expect(apiKeyService.find).not.toHaveBeenCalled();
    expect(request.user).toBeUndefined();
  });
});

describe('getApiKeyId', () => {
  it.each([undefined, null, {}, { apiKeyId: '' }, { apiKeyId: 7 }, 'key-1'])(
    'is nothing for %p',
    user => {
      expect(getApiKeyId(user)).toBeUndefined();
    },
  );
});
