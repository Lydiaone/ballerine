import { describe, expect, it, vi } from 'vitest';
import { SUBMISSION_MARKER } from '../lib/services/http/submission-marker';
import {
  hasAppHost,
  HostEvents,
  HOST_MESSAGE_SOURCE,
  IHostWindow,
  notifyHost,
} from './host-bridge';
import { buildLink, ILinkBrowser, readLinkToken, takeLinkToken } from './link';
import { getLinkState, LinkStates } from './link-state';
import { encodeQr, qrPath, QR_MAX_BYTES } from './qr';

const TOKEN = 'da319555-bc61-4761-9a12-1092bbe182cf';

describe('verification link', () => {
  it('reads the token from the part after "#"', () => {
    expect(readLinkToken(`#t=${TOKEN}`)).toBe(TOKEN);
    expect(readLinkToken(`#lang=tr&t=${TOKEN}`)).toBe(TOKEN);
  });

  it('rejects a missing or malformed token', () => {
    expect(readLinkToken('')).toBeNull();
    expect(readLinkToken('#t=')).toBeNull();
    expect(readLinkToken('#t=short')).toBeNull();
    expect(readLinkToken(`#t=${TOKEN}%0d%0aX-Injected:1`)).toBeNull();
    expect(readLinkToken(`#token=${TOKEN}`)).toBeNull();
  });

  it('builds a link that keeps the token out of the path and the query', () => {
    const link = buildLink(`https://kyc.example.com/verify?utm=1#t=old-token-old-token-old`, TOKEN);

    expect(link).toBe(`https://kyc.example.com/verify#t=${TOKEN}`);
    expect(readLinkToken(new URL(link).hash)).toBe(TOKEN);
    expect(new URL(link).search).toBe('');
  });
});

describe('taking the token out of the address', () => {
  const browser = (
    hash: string,
    stored: Record<string, string> = {},
    // null: the browser does not say.
    navigationType: string | null = 'navigate',
  ) => {
    const replaceState = vi.fn();
    const linkBrowser: ILinkBrowser = {
      location: { hash, pathname: '/verify', search: '?b_lang=fr' },
      history: { replaceState },
      getStorage: () => ({
        getItem: key => stored[key] ?? null,
        setItem: (key, value) => {
          stored[key] = value;
        },
        removeItem: key => {
          delete stored[key];
        },
      }),
      getNavigationType: () => navigationType ?? undefined,
    };

    return { linkBrowser, replaceState, stored };
  };

  it('keeps the token for the tab and removes it from the address', () => {
    const { linkBrowser, replaceState, stored } = browser(`#t=${TOKEN}`);

    expect(takeLinkToken(linkBrowser)).toBe(TOKEN);
    expect(Object.values(stored)).toEqual([TOKEN]);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/verify?b_lang=fr');
  });

  it.each(['reload', 'back_forward'])(
    'finds the kept token when the same page shows again (%s)',
    navigationType => {
      const first = browser(`#t=${TOKEN}`);

      takeLinkToken(first.linkBrowser);

      const again = browser('', first.stored, navigationType);

      expect(takeLinkToken(again.linkBrowser)).toBe(TOKEN);
      expect(again.replaceState).not.toHaveBeenCalled();
    },
  );

  it('does not continue the previous verification when an address without a token is opened', () => {
    const first = browser(`#t=${TOKEN}`);

    takeLinkToken(first.linkBrowser);

    expect(takeLinkToken(browser('', first.stored).linkBrowser)).toBeNull();
    // Nor after a reload of that page.
    expect(Object.values(first.stored)).toEqual([]);
    expect(takeLinkToken(browser('', first.stored, 'reload').linkBrowser)).toBeNull();
  });

  it('does not continue the previous verification when the link is broken', () => {
    const first = browser(`#t=${TOKEN}`);

    takeLinkToken(first.linkBrowser);

    expect(takeLinkToken(browser('#t=cut-off', first.stored, 'reload').linkBrowser)).toBeNull();
    expect(Object.values(first.stored)).toEqual([]);
  });

  it('prefers a new link over the kept token', () => {
    const other = 'ffffffff-bc61-4761-9a12-1092bbe182cf';
    const first = browser(`#t=${TOKEN}`);

    takeLinkToken(first.linkBrowser);

    expect(takeLinkToken(browser(`#t=${other}`, first.stored, 'reload').linkBrowser)).toBe(other);
    expect(Object.values(first.stored)).toEqual([other]);
  });

  it('ignores a kept value that is not a token', () => {
    const { linkBrowser } = browser('', { 'kyc-link-token': '<script>' }, 'reload');

    expect(takeLinkToken(linkBrowser)).toBeNull();
    expect(takeLinkToken(browser('#t=short').linkBrowser)).toBeNull();
  });

  it('leaves the address alone where the tab cannot keep anything', () => {
    const { linkBrowser, replaceState } = browser(`#t=${TOKEN}`);

    linkBrowser.getStorage = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };

    expect(takeLinkToken(linkBrowser)).toBe(TOKEN);
    expect(replaceState).not.toHaveBeenCalled();
    expect(takeLinkToken({ ...linkBrowser, location: { ...linkBrowser.location, hash: '' } })).toBe(
      null,
    );
  });

  it('leaves the address alone where the browser does not say how the page was opened', () => {
    const { linkBrowser, replaceState, stored } = browser(`#t=${TOKEN}`, {}, null);

    expect(takeLinkToken(linkBrowser)).toBe(TOKEN);
    expect(replaceState).not.toHaveBeenCalled();
    expect(stored).toEqual({});
    // A token kept earlier is not used either: the page cannot tell a reload from a new address.
    expect(takeLinkToken(browser('', { 'kyc-link-token': TOKEN }, null).linkBrowser)).toBe(null);
  });
});

describe('link state', () => {
  const request = {
    currentUserEndpoint: '/api/v1/collection-flow/user',
    documentsEndpoint: '/api/v1/collection-flow/documents',
    authorizationHeader: `Bearer ${TOKEN}`,
  };
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const backend = (user: Response, documents?: Response) =>
    vi.fn((url: RequestInfo | URL) =>
      Promise.resolve(String(url).endsWith('/user') ? user : (documents as Response)),
    );

  it('is open when nothing was uploaded', async () => {
    const fetchFn = backend(json(200, { id: 'user' }), json(200, []));

    expect(await getLinkState({ ...request, fetchFn })).toBe(LinkStates.OPEN);
    expect(fetchFn).toHaveBeenCalledWith(request.currentUserEndpoint, {
      headers: { Authorization: request.authorizationHeader },
    });
  });

  it('stays open however many photos are stored, until the flow has finished', async () => {
    const allPhotos = backend(
      json(200, {}),
      json(200, [
        { category: 'selfie', type: 'selfie' },
        { category: 'id_card', type: 'id_card_front' },
        { category: 'id_card', type: 'id_card_back' },
      ]),
    );
    const lookalike = backend(
      json(200, {}),
      json(200, [
        { category: SUBMISSION_MARKER.category, type: 'other' },
        { category: 'other', type: SUBMISSION_MARKER.type },
      ]),
    );

    expect(await getLinkState({ ...request, fetchFn: allPhotos })).toBe(LinkStates.OPEN);
    expect(await getLinkState({ ...request, fetchFn: lookalike })).toBe(LinkStates.OPEN);
  });

  it('is submitted once the flow has stored its marker', async () => {
    const fetchFn = backend(
      json(200, {}),
      json(200, [{ category: 'selfie', type: 'selfie' }, { ...SUBMISSION_MARKER }]),
    );

    expect(await getLinkState({ ...request, fetchFn })).toBe(LinkStates.SUBMITTED);
  });

  it('tells an expired token from an unknown one', async () => {
    const expired = backend(json(401, { message: 'Token has expired' }));
    const unknown = backend(json(401, { message: 'Unauthorized' }));
    const noBody = backend(new Response('', { status: 401 }));

    expect(await getLinkState({ ...request, fetchFn: expired })).toBe(LinkStates.EXPIRED);
    expect(await getLinkState({ ...request, fetchFn: unknown })).toBe(LinkStates.INVALID);
    expect(await getLinkState({ ...request, fetchFn: noBody })).toBe(LinkStates.INVALID);
  });

  it('is unreachable on a server error or a failed request, never invalid', async () => {
    const serverError = backend(json(500, {}));
    const documentsError = backend(json(200, {}), json(502, {}));
    const offline = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));

    expect(await getLinkState({ ...request, fetchFn: serverError })).toBe(LinkStates.UNREACHABLE);
    expect(await getLinkState({ ...request, fetchFn: documentsError })).toBe(
      LinkStates.UNREACHABLE,
    );
    expect(await getLinkState({ ...request, fetchFn: offline })).toBe(LinkStates.UNREACHABLE);
  });
});

describe('host notifications', () => {
  const expected = { source: HOST_MESSAGE_SOURCE, event: HostEvents.SUBMITTED };

  it('reaches every kind of host that is present', () => {
    const reactNative = vi.fn();
    const channel = vi.fn();
    const ios = vi.fn();
    const parent = { postMessage: vi.fn() };

    notifyHost(HostEvents.SUBMITTED, {
      ReactNativeWebView: { postMessage: reactNative },
      LydiaKyc: { postMessage: channel },
      webkit: { messageHandlers: { lydiaKyc: { postMessage: ios } } },
      parent,
    });

    expect(JSON.parse(reactNative.mock.calls[0][0] as string)).toEqual(expected);
    expect(JSON.parse(channel.mock.calls[0][0] as string)).toEqual(expected);
    expect(ios).toHaveBeenCalledWith(expected);
    expect(parent.postMessage).toHaveBeenCalledWith(expected, '*');
  });

  it('does nothing in a plain browser tab, where the page is its own parent', () => {
    const tab: IHostWindow = {};
    const postMessage = vi.fn();

    tab.parent = Object.assign(tab, { postMessage });

    expect(() => notifyHost(HostEvents.CLOSED, tab)).not.toThrow();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('survives a host channel that cannot take messages', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const reactNative = vi.fn();
    const broken = {
      ReactNativeWebView: { postMessage: reactNative },
      // An Android interface exposing another method, or a page element with this id.
      LydiaKyc: { onEvent: vi.fn() },
      webkit: {
        messageHandlers: {
          lydiaKyc: {
            postMessage: () => {
              throw new Error('handler was removed');
            },
          },
        },
      },
    } as unknown as IHostWindow;

    expect(() => notifyHost(HostEvents.CLOSED, broken)).not.toThrow();
    expect(reactNative).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });

  it('recognises a mobile app by its message channel', () => {
    expect(hasAppHost({})).toBe(false);
    expect(hasAppHost({ LydiaKyc: { onEvent: vi.fn() } } as unknown as IHostWindow)).toBe(false);
    expect(hasAppHost({ ReactNativeWebView: { postMessage: vi.fn() } })).toBe(true);
    expect(hasAppHost({ LydiaKyc: { postMessage: vi.fn() } })).toBe(true);
    expect(
      hasAppHost({ webkit: { messageHandlers: { lydiaKyc: { postMessage: vi.fn() } } } }),
    ).toBe(true);
    // A web page embedding the verification in a frame is not an app.
    expect(hasAppHost({ parent: { postMessage: vi.fn() } })).toBe(false);
  });
});

describe('QR code', () => {
  const finderRow = (row: boolean[], from: number) =>
    row
      .slice(from, from + 7)
      .map(dark => (dark ? '1' : '0'))
      .join('');

  it('picks the smallest size that fits the text', () => {
    // Level M byte capacities: version 1 holds 14 bytes, version 2 holds 26, version 9 holds 180.
    expect(encodeQr('a'.repeat(14))).toHaveLength(21);
    expect(encodeQr('a'.repeat(15))).toHaveLength(25);
    expect(encodeQr('a'.repeat(QR_MAX_BYTES))).toHaveLength(53);
    expect(QR_MAX_BYTES).toBe(180);
  });

  it('refuses text that does not fit, counted in bytes', () => {
    expect(() => encodeQr('a'.repeat(QR_MAX_BYTES + 1))).toThrow(/too long/);
    expect(() => encodeQr('é'.repeat(QR_MAX_BYTES / 2 + 1))).toThrow(/too long/);
  });

  it('draws the three finder patterns and the timing pattern', () => {
    const modules = encodeQr(`https://kyc.example.com/#t=${TOKEN}`);
    const size = modules.length;

    expect(modules.every(row => row.length === size)).toBe(true);
    [0, size - 7].forEach(x => {
      expect(finderRow(modules[0], x)).toBe('1111111');
      expect(finderRow(modules[1], x)).toBe('1000001');
      expect(finderRow(modules[3], x)).toBe('1011101');
    });
    expect(finderRow(modules[size - 1], 0)).toBe('1111111');
    expect(finderRow(modules[size - 4], 0)).toBe('1011101');
    // No finder pattern in the bottom right corner.
    expect(finderRow(modules[size - 1], size - 7)).not.toBe('1111111');

    for (let i = 8; i < size - 8; i++) {
      expect(modules[6][i]).toBe(i % 2 === 0);
      expect(modules[i][6]).toBe(i % 2 === 0);
    }
  });

  // Checked against an independent decoder (zxing-cpp), which reads this symbol as "HELLO".
  it('encodes a known text to a known symbol', () => {
    const rows = encodeQr('HELLO').map(row => row.map(dark => (dark ? '#' : '.')).join(''));

    expect(rows).toMatchInlineSnapshot(`
      [
        "#######.##.#..#######",
        "#.....#..##.#.#.....#",
        "#.###.#..####.#.###.#",
        "#.###.#.#..#..#.###.#",
        "#.###.#.#...#.#.###.#",
        "#.....#.#.##..#.....#",
        "#######.#.#.#.#######",
        "........#####........",
        "#...#.######.#####..#",
        "...###..#.###..#.####",
        "#.##..#.#.##..###..#.",
        "###..#...#...##.#....",
        "..#.###..#..###...##.",
        "........###.###..#.##",
        "#######.##..##...#.#.",
        "#.....#....##..#...#.",
        "#.###.#.#..#..###.#.#",
        "#.###.#....##....#.##",
        "#.###.#..###..####...",
        "#.....#..#...##......",
        "#######.#...#####.#.#",
      ]
    `);
  });

  // The largest size, which carries version information next to two of its corners. Checked
  // against an independent decoder (zxing-cpp), which reads this symbol back as the same text.
  it('encodes the longest text to a known symbol', () => {
    const modules = encodeQr('https://kyc.example.com/verify/'.repeat(5) + 'x'.repeat(25));
    let checksum = 0;

    modules.flat().forEach(dark => {
      checksum = (Math.imul(checksum, 31) + (dark ? 1 : 0)) >>> 0;
    });

    expect(modules).toHaveLength(53);
    expect(modules.flat().filter(Boolean)).toHaveLength(1438);
    expect(checksum).toBe(2162229156);
  });

  it('draws one square per dark module, shifted by the quiet zone', () => {
    const modules = [
      [true, false],
      [false, true],
    ];

    expect(qrPath(modules, 4)).toBe('M4 4h1v1h-1zM5 5h1v1h-1z');
    expect(qrPath(modules, 0)).toBe('M0 0h1v1h-1zM1 1h1v1h-1z');
  });
});
