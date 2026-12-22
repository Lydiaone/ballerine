// Opens a verification link with the real SDK behind it (nothing replaced but the network and
// image loading) and checks that the flow's first screen appears.
import { screen, waitFor } from '@testing-library/svelte';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const TOKEN = 'da319555-bc61-4761-9a12-1092bbe182cf';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
const realFetch = globalThis.fetch;
const RealImage = globalThis.Image;

// jsdom never loads images, and the SDK waits for the first screen's images before it starts.
class LoadedImage {
  onload?: () => void;
  private address = '';

  get src() {
    return this.address;
  }

  set src(value: string) {
    this.address = value;
    setTimeout(() => this.onload?.());
  }
}

describe('verification link on a phone', () => {
  const requests: { url: string; authorization?: string }[] = [];

  beforeAll(() => {
    const brandTexts = readFileSync(resolve('public/lydia-one/translations.json'), 'utf8');

    // Set by the Vite config when the page is built.
    vi.stubGlobal('__APP_VERSION__', 'test');
    vi.stubGlobal('Image', LoadedImage);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);

        requests.push({
          url,
          authorization: (init?.headers as Record<string, string> | undefined)?.Authorization,
        });

        if (url.endsWith('/lydia-one/translations.json'))
          return Promise.resolve(new Response(brandTexts));
        if (url.endsWith('/collection-flow/link'))
          return Promise.resolve(
            new Response(
              // The consent the page asks for, already given (CONSENT_VERSION in page.ts).
              '{"state":"open","returnUrl":null,"consent":true,"consentVersion":"2026-12-11"}',
            ),
          );
        if (url.endsWith('.svg')) return Promise.resolve(new Response('<svg></svg>'));

        return Promise.resolve(new Response('', { status: 404 }));
      }),
    );
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(PHONE);
    window.sessionStorage.clear();
    window.history.replaceState(null, '', `/#t=${TOKEN}`);
  });

  afterAll(() => {
    vi.stubGlobal('fetch', realFetch);
    vi.stubGlobal('Image', RealImage);
    vi.restoreAllMocks();
  });

  it('shows the welcome screen and keeps the token out of every address', async () => {
    await import('./main');

    await waitFor(() => expect(screen.getByText('Verify your identity')).toBeInTheDocument(), {
      timeout: 5000,
    });
    expect(screen.getByRole('button', { name: /Start verification/ })).toBeInTheDocument();

    const backendCalls = requests.filter(request => request.url.includes('/collection-flow/'));

    expect(backendCalls.map(request => request.url)).toEqual(['/api/v1/collection-flow/link']);
    backendCalls.forEach(request => expect(request.authorization).toBe(`Bearer ${TOKEN}`));
    // The token is in no address.
    requests.forEach(request => expect(request.url).not.toContain(TOKEN));
    // Nothing is fetched from another site.
    expect(requests.filter(request => /^https?:/.test(request.url))).toEqual([]);
    // The metrics pixel, which reports to a Ballerine server, is off.
    expect(document.querySelector('img[alt="ballerine metrics"]')).toBeNull();
    // Loading the whole SDK for the first time takes several seconds.
  }, 30000);

  it('has no address of another site in any step, nor for the font', async () => {
    const { get } = await import('svelte/store');
    const { configuration } = await import('../lib/contexts/configuration');
    const outside: string[] = [];
    // Inline SVG images carry the SVG namespace address, which is never fetched.
    const isOutside = (value: string) =>
      /https?:\/\//.test(value.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''));
    const collect = (value: unknown, path: string) => {
      if (typeof value === 'string' && isOutside(value)) outside.push(`${path}: ${value}`);

      if (value && typeof value === 'object') {
        // A disabled element is never shown or fetched.
        if ((value as { disabled?: boolean }).disabled) return;

        Object.entries(value).forEach(([key, entry]) => collect(entry, `${path}.${key}`));
      }
    };
    const { flows, general } = get(configuration);

    collect(flows.kyc.steps, 'steps');
    collect(general, 'general');

    expect(outside).toEqual([]);
    expect(document.querySelector('link[rel="stylesheet"]')).toHaveAttribute(
      'href',
      '/lydia-one/fonts/manrope.css',
    );
  });

  it('removes the flow for good when the upload fails', async () => {
    const { get } = await import('svelte/store');
    const { configuration } = await import('../lib/contexts/configuration');
    const { currentStepId } = await import('../lib/contexts/app-state');
    const getUserMedia = vi.fn(() => new Promise<MediaStream>(() => undefined));

    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    get(configuration).flows.kyc.callbacks?.onFlowError?.({} as never);

    expect(await screen.findByRole('heading')).toHaveTextContent("We couldn't send your photos");
    expect(screen.queryByText('Verify your identity')).toBeNull();

    // A flow left alive would follow the step change and switch the camera on.
    currentStepId.set('selfie-liveness');
    await new Promise(resolve => setTimeout(resolve, 300));

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByRole('heading')).toHaveTextContent("We couldn't send your photos");

    Reflect.deleteProperty(window.navigator, 'mediaDevices');
  });
});
