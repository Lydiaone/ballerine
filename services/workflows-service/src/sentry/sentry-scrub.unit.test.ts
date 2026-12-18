import type { Event } from '@sentry/node';
import { scrubBreadcrumb, scrubSentryEvent } from './sentry-scrub';

describe('scrubSentryEvent', () => {
  it("keeps a request's method and address, without its query, headers, cookies or body", () => {
    const event = scrubSentryEvent({
      request: {
        method: 'POST',
        url: 'https://kyc.example.com/api/v1/external/verifications?userId=person-42',
        query_string: 'userId=person-42',
        headers: { authorization: 'Bearer secret-key', cookie: 'session=abc' },
        cookies: { session: 'abc' },
        data: { firstName: 'Ada' },
      },
    } as Event);

    expect(event.request).toEqual({
      method: 'POST',
      url: 'https://kyc.example.com/api/v1/external/verifications',
    });
  });

  it('keeps only the id of a user and only the extras this service sets', () => {
    const event = scrubSentryEvent({
      user: { id: 'user:reviewer-1', email: 'ada@example.com', username: 'ada' },
      extra: {
        reqId: 'req-1',
        errorName: 'NotFoundException',
        error: { config: { headers: { Authorization: 'Bearer token' } } },
        body: { firstName: 'Ada' },
      },
    } as Event);

    expect(event.user).toEqual({ id: 'user:reviewer-1' });
    expect(event.extra).toEqual({ reqId: 'req-1', errorName: 'NotFoundException' });
  });

  it('removes queries and bodies from spans and breadcrumbs', () => {
    const event = scrubSentryEvent({
      type: 'transaction',
      spans: [
        {
          description: 'GET https://bucket.s3.amazonaws.com/photo.jpg?X-Amz-Signature=abc',
          data: {
            url: 'https://bucket/photo.jpg?X-Amz-Signature=abc',
            'http.query': 'x',
            method: 'GET',
          },
        },
      ],
      breadcrumbs: [{ category: 'http', data: { url: '/api/v1/x?token=abc', method: 'GET' } }],
    } as unknown as Event);

    expect(event.spans?.[0]).toMatchObject({
      description: 'GET https://bucket.s3.amazonaws.com/photo.jpg',
      data: { url: 'https://bucket/photo.jpg', method: 'GET' },
    });
    expect(event.spans?.[0]?.data).not.toHaveProperty('http.query');
    expect(event.breadcrumbs?.[0]?.data).toEqual({ url: '/api/v1/x', method: 'GET' });
  });

  it('leaves a breadcrumb without data as it is', () => {
    expect(scrubBreadcrumb({ message: 'started' })).toEqual({ message: 'started' });
  });
});
