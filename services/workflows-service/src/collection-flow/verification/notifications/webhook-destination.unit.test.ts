import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

import { DeliveryError, isPublicAddress, postJson, toDestination } from './webhook-destination';

const codeOf = async (action: () => unknown) => {
  try {
    await action();
  } catch (error) {
    return error instanceof DeliveryError ? error.code : `not a DeliveryError: ${String(error)}`;
  }

  return 'no error';
};

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.1', '2606:4700:4700::1111'])(
    'takes %s as public',
    address => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );

  it.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    'example.com',
    '',
    '1.2.3',
  ])('takes %s as not public', address => {
    expect(isPublicAddress(address)).toBe(false);
  });
});

describe('toDestination', () => {
  it('takes an https address', () => {
    expect(toDestination('https://app.example.com/hooks/kyc?x=1', false).href).toBe(
      'https://app.example.com/hooks/kyc?x=1',
    );
  });

  it.each([
    ['http://app.example.com/hook', 'address-not-https'],
    ['ftp://app.example.com/hook', 'address-not-https'],
    ['javascript:alert(1)', 'address-not-https'],
    ['file:///etc/passwd', 'address-not-https'],
    ['https://user:secret@app.example.com/hook', 'address-with-credentials'],
    ['https://127.0.0.1/hook', 'private-address'],
    ['https://2130706433/hook', 'private-address'],
    ['https://0x7f.1/hook', 'private-address'],
    ['https://[::1]/hook', 'private-address'],
    ['https://[::ffff:127.0.0.1]/hook', 'private-address'],
    ['https://169.254.169.254/latest/meta-data', 'private-address'],
    ['https://10.0.0.5:8443/hook', 'private-address'],
    ['not an address', 'invalid-address'],
    ['', 'invalid-address'],
    [undefined, 'invalid-address'],
    [{ url: 'https://app.example.com' }, 'invalid-address'],
  ])('refuses %p (%s)', async (value, code) => {
    expect(await codeOf(() => toDestination(value, false))).toBe(code);
  });

  it('takes plain http and private addresses only when local addresses are allowed', () => {
    expect(toDestination('http://127.0.0.1:9000/hook', true).href).toBe(
      'http://127.0.0.1:9000/hook',
    );
    expect(toDestination('http://webhook-sink:9000/', true).hostname).toBe('webhook-sink');
  });

  it('refuses other schemes and credentials even when local addresses are allowed', async () => {
    expect(await codeOf(() => toDestination('file:///etc/passwd', true))).toBe('address-not-https');
    expect(await codeOf(() => toDestination('http://a:b@127.0.0.1/', true))).toBe(
      'address-with-credentials',
    );
  });
});

describe('postJson', () => {
  let server: http.Server;
  let received: Array<{
    method?: string;
    url?: string;
    headers: http.IncomingHttpHeaders;
    body: string;
  }>;
  let respond: (request: http.IncomingMessage, response: http.ServerResponse) => void;

  const address = (path = '/hook') =>
    new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);

  beforeEach(async () => {
    received = [];
    respond = (_request, response) => response.writeHead(204).end();
    server = http.createServer((request, response) => {
      let body = '';

      request.on('data', chunk => (body += chunk));
      request.on('end', () => {
        received.push({ method: request.method, url: request.url, headers: request.headers, body });
        respond(request, response);
      });
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    await new Promise(resolve => server.close(resolve));
  });

  const post = (overrides: Partial<Parameters<typeof postJson>[0]> = {}) =>
    postJson({
      body: '{"a":"é"}',
      headers: { 'X-Test': 'yes' },
      timeoutMs: 2000,
      allowLocal: true,
      ...overrides,
      url: overrides.url ?? address(),
    });

  it('posts the body as JSON with the given headers and resolves with the status', async () => {
    expect(await post()).toBe(204);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ method: 'POST', url: '/hook', body: '{"a":"é"}' });
    expect(received[0]?.headers).toMatchObject({
      'content-type': 'application/json',
      'content-length': '10',
      'x-test': 'yes',
    });
  });

  it('resolves with the status of an answer that is not a success', async () => {
    respond = (_request, response) => response.writeHead(500).end('no');

    expect(await post()).toBe(500);
  });

  it('does not follow a redirect', async () => {
    respond = (_request, response) =>
      response.writeHead(302, { Location: address('/elsewhere').href }).end();

    expect(await post()).toBe(302);
    expect(received).toHaveLength(1);
  });

  it('gives up when no answer comes in time', async () => {
    respond = () => undefined;

    expect(await codeOf(() => post({ timeoutMs: 100 }))).toBe('timeout');
  });

  it('reports a refused connection by its code only', async () => {
    const url = address();

    await new Promise(resolve => server.close(resolve));

    expect(await codeOf(() => post({ url }))).toBe('network-ECONNREFUSED');

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  it('sends nothing to a private address written as numbers', async () => {
    expect(await codeOf(() => post({ allowLocal: false }))).toBe('private-address');
    expect(received).toHaveLength(0);
  });

  it('sends nothing to a name that resolves to a private address', async () => {
    const url = new URL(`http://localhost:${(server.address() as AddressInfo).port}/hook`);

    expect(await codeOf(() => post({ url, allowLocal: false }))).toBe('private-address');
    expect(received).toHaveLength(0);
  });
});
