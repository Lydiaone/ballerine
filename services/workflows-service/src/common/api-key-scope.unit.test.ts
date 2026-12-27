import { isOpenToApiKey } from './api-key-scope';

describe('isOpenToApiKey', () => {
  const original = process.env.LEGACY_INTEGRATION_API_ENABLED;

  afterEach(() => {
    process.env.LEGACY_INTEGRATION_API_ENABLED = original;
  });

  describe('by default', () => {
    beforeEach(() => {
      delete process.env.LEGACY_INTEGRATION_API_ENABLED;
    });

    it.each([
      '/api/v1/external/verifications',
      '/api/v1/external/verifications/',
      '/api/v1/external/verifications?projectId=p',
      '/api/v1/external/verifications?userId=7f1c0d3e-5a1b-4c6d-8e9f-0a1b2c3d4e5f',
      '/api/v1/external/verifications/cmxit4mfd000bnqe8fofwsnv8',
      '/api/v1/external/verifications/cmxit4mfd000bnqe8fofwsnv8/link',
      '/api/v1/external/verifications/cmxit4mfd000bnqe8fofwsnv8/details',
    ])('accepts a key on %s', url => {
      expect(isOpenToApiKey(url)).toBe(true);
    });

    it.each([
      '/api/v1/external/workflows/run',
      '/api/v1/external/workflows/create-token',
      '/api/v1/external/workflows/case-1',
      '/api/v1/external/workflows/case-1/send-event',
      '/api/v1/external/end-users',
      '/api/v1/internal/workflows/case-1/decision/passport:passport',
      '/api/v1/collection-flow/submit?workflowId=case-1',
      '/api/v1/external/verifications/../workflows/run',
      '/api/v1/external/verifications/%2e%2e/workflows/run',
      '/api/v1/external/verifications/case-1/link/more',
      '/api/v1/external/verifications/case-1/details/more',
      '/api/v1/external/verifications/case-1/detailsx',
      '/api/v1/external/verifications/details/details/details',
      '/api/v1/external/verifications/case-1/event',
      '/api/v1/external/verificationsx',
      '/api/v2/external/verifications',
      '',
    ])('ignores a key on %s', url => {
      expect(isOpenToApiKey(url)).toBe(false);
    });
  });

  it('accepts a key everywhere when the integration API is switched on', () => {
    process.env.LEGACY_INTEGRATION_API_ENABLED = 'true';

    expect(isOpenToApiKey('/api/v1/external/workflows/run')).toBe(true);
  });
});
