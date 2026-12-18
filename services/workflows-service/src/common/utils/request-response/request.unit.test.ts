import type { Request } from 'express';

import { getReqMetadataObj } from './request';

const request = (overrides: Record<string, unknown> = {}) =>
  ({
    id: 'request-1',
    startTime: Date.parse('2026-12-11T12:00:00Z'),
    method: 'POST',
    originalUrl: '/api/v1/external/verifications?userId=user-42',
    query: { userId: 'user-42' },
    params: { id: 'case-1' },
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer secret-key',
      cookie: 'session=abc',
      'x-hmac-signature': 'sig',
      'user-agent': 'curl/8',
    },
    body: { userId: 'user-42', firstName: 'Ada', lastName: 'Lovelace' },
    user: {
      type: 'user',
      user: { id: 'reviewer-1', email: 'ruth@example.com', firstName: 'Ruth' },
      projectIds: ['project-1'],
    },
    ip: '10.0.0.1',
    get: (name: string) => (name === 'user-agent' ? 'curl/8' : 'https://page.example/#t=token'),
    ...overrides,
  } as unknown as Request<unknown>);

describe('getReqMetadataObj', () => {
  it('keeps what tells requests apart and nothing a person sent or that identifies them', () => {
    const logged = getReqMetadataObj(request());

    expect(logged).toEqual({
      startTime: '2026-12-11T12:00:00.000Z',
      'X-Request-ID': 'request-1',
      queryFields: ['userId'],
      params: { id: 'case-1' },
      url: '/api/v1/external/verifications',
      method: 'POST',
      headers: { headers: { 'content-type': 'application/json', 'user-agent': 'curl/8' } },
      bodyFields: ['userId', 'firstName', 'lastName'],
      caller: { type: 'user', id: 'reviewer-1' },
      ip: '10.0.0.1',
      userAgent: 'curl/8',
    });

    const text = JSON.stringify(logged);

    for (const value of [
      'user-42',
      'Ada',
      'Lovelace',
      'secret-key',
      'session=abc',
      'ruth@',
      'Ruth',
      'token',
    ]) {
      expect(text).not.toContain(value);
    }
  });

  it('names a product by its customer id', () => {
    expect(
      getReqMetadataObj(
        request({ user: { type: 'customer', customer: { id: 'customer-1', subscriptions: [] } } }),
      ).caller,
    ).toEqual({ type: 'customer', id: 'customer-1' });
  });

  it('copes with a request without a body, a caller or a query', () => {
    const logged = getReqMetadataObj(
      request({ body: undefined, user: undefined, query: undefined }),
    );

    expect(logged).not.toHaveProperty('bodyFields');
    expect(logged.caller).toBeUndefined();
    expect(logged.queryFields).toEqual([]);
  });
});
