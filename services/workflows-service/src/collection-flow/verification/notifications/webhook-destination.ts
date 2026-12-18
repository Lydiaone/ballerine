import { lookup as dnsLookup } from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** Why a message could not be delivered, as a short code that is safe to store and log. */
export class DeliveryError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

// Addresses that are not on the public internet: this machine, private networks, link-local
// addresses (where cloud providers serve instance credentials), and ranges set aside for
// documentation, tests and multicast.
const notPublic = new BlockList();

[
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].forEach(([network, prefix]) => notPublic.addSubnet(network as string, prefix as number, 'ipv4'));

[
  ['::', 96],
  ['fec0::', 10],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
].forEach(([network, prefix]) => notPublic.addSubnet(network as string, prefix as number, 'ipv6'));

const IPV4_IN_IPV6 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** Whether an IP address is one on the public internet. Anything that is not an address is not. */
export const isPublicAddress = (address: string): boolean => {
  const mapped = IPV4_IN_IPV6.exec(address);

  if (mapped) return isPublicAddress(mapped[1] as string);

  const family = isIP(address);

  if (family === 4) return !notPublic.check(address, 'ipv4');

  if (family === 6) {
    // An IPv4 address written in IPv6 form, in hexadecimal: checked against both lists.
    return !notPublic.check(address, 'ipv6') && !/^::ffff:/i.test(address);
  }

  return false;
};

/** KYC_WEBHOOK_ALLOW_LOCAL=true: plain http and private addresses are accepted. For a demo. */
export const isLocalDestinationAllowed = (value = process.env.KYC_WEBHOOK_ALLOW_LOCAL) =>
  value === 'true';

/**
 * The address a product configured for its messages, if it is one this service sends to: https,
 * no credentials inside the address, and not a private address written out as numbers. A host
 * name is checked again when it is resolved (see postJson).
 */
export const toDestination = (value: unknown, allowLocal: boolean) => {
  let url: URL;

  try {
    url = new URL(typeof value === 'string' ? value : '');
  } catch {
    throw new DeliveryError('invalid-address');
  }

  if (url.protocol !== 'https:' && !(allowLocal && url.protocol === 'http:')) {
    throw new DeliveryError('address-not-https');
  }

  if (url.username || url.password) throw new DeliveryError('address-with-credentials');

  const host = url.hostname.replace(/^\[|\]$/g, '');

  if (!host) throw new DeliveryError('invalid-address');

  if (!allowLocal && isIP(host) && !isPublicAddress(host)) {
    throw new DeliveryError('private-address');
  }

  return url;
};

// Resolves a host name and refuses the answer when any of its addresses is not public. The
// connection is then made to the address that was checked, so a name cannot answer with a
// public address for the check and a private one for the connection.
export const publicOnlyLookup = ((
  hostname: string,
  options: object,
  callback: (error: Error | null, address?: unknown, family?: number) => void,
) => {
  // With the `all` option the answer is a list of addresses, otherwise a single one.
  const answer = (error: Error | null, address?: unknown, family?: number) => {
    if (error) return callback(error, address, family);

    const entries: unknown[] = Array.isArray(address) ? address : [{ address }];
    const addresses = entries.map(entry => (entry as { address?: unknown } | null)?.address);
    const isPublic =
      addresses.length > 0 &&
      addresses.every(entry => typeof entry === 'string' && isPublicAddress(entry));

    if (!isPublic) return callback(new DeliveryError('private-address'), address, family);

    callback(null, address, family);
  };

  dnsLookup(hostname, options, answer as never);
}) as unknown as LookupFunction;

/**
 * Sends a JSON body and resolves with the status code of the answer. Redirects are not followed:
 * the answer to a redirect is its 3xx code. The answer's body is not read.
 */
export const postJson = ({
  url,
  body,
  headers,
  timeoutMs,
  allowLocal,
}: {
  url: URL;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  allowLocal: boolean;
}) =>
  new Promise<number>((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');

    // An address written out as numbers is never resolved, so it is checked here.
    if (!allowLocal && isIP(host) && !isPublicAddress(host)) {
      return reject(new DeliveryError('private-address'));
    }

    const send = url.protocol === 'https:' ? https.request : http.request;
    const request = send(url, {
      method: 'POST',
      // A connection of its own, closed afterwards: nothing is kept open towards the product.
      agent: false,
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)),
      },
      ...(!allowLocal && { lookup: publicOnlyLookup }),
    });
    // One limit for the whole exchange, from resolving the name to the first line of the answer.
    const timer = setTimeout(() => request.destroy(new DeliveryError('timeout')), timeoutMs);

    request.on('response', response => {
      clearTimeout(timer);
      resolve(response.statusCode ?? 0);
      response.destroy();
    });
    request.on('error', (error: Error & { code?: unknown }) => {
      clearTimeout(timer);

      if (error instanceof DeliveryError) return reject(error);

      // Only the error's code: its message can hold the address.
      const hasCode = typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code);

      reject(new DeliveryError(hasCode ? `network-${error.code as string}` : 'network'));
    });
    request.end(body);
  });
