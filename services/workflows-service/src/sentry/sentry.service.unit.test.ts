import { toSentryRequest, toSentryUser } from './sentry.service';

describe('what Sentry is told', () => {
  it('names a reviewer by id, without their name or email', () => {
    expect(
      toSentryUser({
        type: 'user',
        user: { id: 'reviewer-1', firstName: 'Ada', email: 'ada@example.com' },
      }),
    ).toEqual({ id: 'user:reviewer-1' });
  });

  it("names the person by id, never with the link's token", () => {
    const tokenScope = {
      id: 'token-row-1',
      token: '6f1c2d4e-secret',
      endUserId: 'end-user-3',
      workflowRuntimeDataId: 'case-1',
    };

    expect(toSentryUser(tokenScope)).toEqual({ id: 'endUser:end-user-3' });
    expect(JSON.stringify(toSentryUser(tokenScope))).not.toContain('secret');
  });

  it('names a product by its customer id', () => {
    expect(
      toSentryUser({ type: 'customer', customer: { id: 'customer-1', name: 'Acme' } }),
    ).toEqual({
      id: 'customer:customer-1',
    });
  });

  it('tells nothing for no caller', () => {
    expect(toSentryUser(undefined)).toBeUndefined();
    expect(toSentryUser('x')).toBeUndefined();
  });

  it('passes on the route and the field names of a request, not its values or query', () => {
    expect(
      toSentryRequest({
        method: 'DELETE',
        url: '/api/v1/external/verifications?userId=person-42',
        body: { firstName: 'Ada', lastName: 'Lovelace' },
      }),
    ).toEqual({
      origin: '/api/v1/external/verifications',
      action: 'DELETE',
      bodyFields: ['firstName', 'lastName'],
    });
  });
});
