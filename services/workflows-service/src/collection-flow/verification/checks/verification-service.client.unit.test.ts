import { VerificationServiceClient, VerificationServiceError } from './verification-service.client';

const photo = (name: string) => ({ content: Buffer.from(name), mimeType: 'image/jpeg' });

const answer = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () =>
      body === undefined ? Promise.reject(new Error('not JSON')) : Promise.resolve(body),
  } as never);

describe('VerificationServiceClient', () => {
  const settings = {
    url: process.env.VERIFICATION_SERVICE_URL,
    token: process.env.VERIFICATION_SERVICE_TOKEN,
  };
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;
  const client = new VerificationServiceClient();

  beforeEach(() => {
    process.env.VERIFICATION_SERVICE_URL = 'http://verification:8000/';
    process.env.VERIFICATION_SERVICE_TOKEN = 'service-token';
    fetchMock.mockReset();
    global.fetch = fetchMock as never;
  });

  afterAll(() => {
    global.fetch = originalFetch;
    Object.entries({
      VERIFICATION_SERVICE_URL: settings.url,
      VERIFICATION_SERVICE_TOKEN: settings.token,
    }).forEach(([name, value]) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  });

  it.each([
    ['an address and a token', 'http://verification:8000', 'token', true],
    ['no address', '', 'token', false],
    ['no token', 'http://verification:8000', '', false],
  ])('is configured with %s: %s', (_, url, token, expected) => {
    process.env.VERIFICATION_SERVICE_URL = url;
    process.env.VERIFICATION_SERVICE_TOKEN = token;

    expect(client.isConfigured()).toBe(expected);
  });

  it('sends the front and back of a document under the names the service expects', async () => {
    fetchMock.mockResolvedValue(answer(200, { identity: { source: 'mrz' } }));

    await expect(client.readDocument(photo('front'), photo('back'))).resolves.toEqual({
      identity: { source: 'mrz' },
    });

    const [url, request] = fetchMock.mock.calls[0];

    expect(url).toBe('http://verification:8000/v1/documents/read');
    expect(request.method).toBe('POST');
    expect(request.headers).toEqual({ Authorization: 'Bearer service-token' });
    // An answer that points elsewhere is not followed with the photos and the token.
    expect(request.redirect).toBe('error');
    expect([...request.body.keys()]).toEqual(['image', 'back']);
    expect(await request.body.get('image').text()).toBe('front');
    expect(request.body.get('image').type).toBe('image/jpeg');
  });

  it('leaves out the back of a document that has none', async () => {
    fetchMock.mockResolvedValue(answer(200, {}));

    await client.readDocument(photo('front'));

    expect([...fetchMock.mock.calls[0][1].body.keys()]).toEqual(['image']);
  });

  it('sends the selfie and the document to be compared', async () => {
    fetchMock.mockResolvedValue(answer(200, { decision: 'match' }));

    await expect(client.matchFaces(photo('selfie'), photo('front'))).resolves.toEqual({
      decision: 'match',
    });

    const [url, request] = fetchMock.mock.calls[0];

    expect(url).toBe('http://verification:8000/v1/faces/match');
    expect([...request.body.keys()]).toEqual(['selfie', 'document']);
    expect(await request.body.get('selfie').text()).toBe('selfie');
  });

  it.each([413, 422])(
    'reports photos the service will not take (status %s) as refused, with its reason',
    async status => {
      fetchMock.mockResolvedValue(answer(status, { detail: 'selfie: not an image' }));

      await expect(client.matchFaces(photo('selfie'), photo('front'))).rejects.toMatchObject({
        kind: 'refused',
        message: 'selfie: not an image',
      });
    },
  );

  it('cuts a long reason short', async () => {
    fetchMock.mockResolvedValue(answer(422, { detail: 'x'.repeat(1000) }));

    await expect(client.readDocument(photo('front'))).rejects.toMatchObject({
      message: 'x'.repeat(200),
    });
  });

  it.each([
    ['the service refusing the form of the request', answer(422, { detail: [{ loc: ['body'] }] })],
    ['a wrong token', answer(401, { detail: 'Unauthorized' })],
    ['a failure in the service', answer(500, undefined)],
    ['an answer that is not JSON', answer(200, undefined)],
  ])('reports %s as unavailable, to be tried again', async (_, response) => {
    fetchMock.mockResolvedValue(response);

    const error = await client.readDocument(photo('front')).catch(caught => caught);

    expect(error).toBeInstanceOf(VerificationServiceError);
    expect(error.kind).toBe('unavailable');
    expect(error.message).not.toContain('service-token');
  });

  it('reports a service that cannot be reached as unavailable, without the cause', async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:8000'), { name: 'TypeError' }),
    );

    await expect(client.readDocument(photo('front'))).rejects.toMatchObject({
      kind: 'unavailable',
      message: 'The verification service did not answer /v1/documents/read: TypeError.',
    });
  });
});
