import { fireEvent, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Imported before any other SDK module: see the note in the stand-in for '../main' below.
import { createVerificationPage, HANDOFF_POLL_MS } from './page';
import { flows } from '../main';
import { currentStepId } from '../lib/contexts/app-state';
import { configuration } from '../lib/contexts/configuration';
import { currentLanguage } from '../lib/contexts/translation';
import { SUBMISSION_MARKER } from '../lib/services/http/submission-marker';
import { notifyHost } from './host-bridge';

const TOKEN = 'da319555-bc61-4761-9a12-1092bbe182cf';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';

// flows.init() preloads images, which never finish loading in jsdom. The stand-in keeps the part
// the page relies on: the backend address and the token end up in the configuration store.
vi.mock('../main', async () => {
  const { configuration } = await import('../lib/contexts/configuration');

  // The real module loads this next; the SDK's modules import each other in a circle and only
  // initialise correctly in that order.
  await import('../lib/contexts/app-state/utils');

  return {
    flows: {
      init: vi.fn((options: { backendConfig: Record<string, unknown> }) => {
        configuration.update(current => ({
          ...current,
          backendConfig: { ...current.backendConfig, ...options.backendConfig },
        }));

        return Promise.resolve();
      }),
      // Returns the function that removes the flow again.
      mount: vi.fn(() => vi.fn()),
    },
  };
});

// Host messages are recorded here; the channels themselves are tested in hosted.test.ts.
vi.mock('./host-bridge', async () => ({
  ...(await vi.importActual<typeof import('./host-bridge')>('./host-bridge')),
  notifyHost: vi.fn(),
}));

const mount = flows.mount as unknown as ReturnType<typeof vi.fn>;
const unmount = (mountCall = 0) => mount.mock.results[mountCall].value as ReturnType<typeof vi.fn>;
// How the browser says the page was opened: "navigate" for an address, "reload" for a reload.
const openedBy = (type: string) =>
  Object.defineProperty(window.performance, 'getEntriesByType', {
    configurable: true,
    value: () => [{ type }],
  });
const hostEvents = () =>
  (notifyHost as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([event]) => event as string);

interface IBackend {
  user: () => Response;
  documents: () => Response;
}

interface IFlowCallbacks {
  onFlowComplete: () => void;
  onFlowError: () => void;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const photos = [
  { category: 'selfie', type: 'selfie' },
  { category: 'id_card', type: 'id_card_front' },
  { category: 'id_card', type: 'id_card_back' },
];
const submittedDocuments = [...photos, SUBMISSION_MARKER];

const realFetch = globalThis.fetch;

let backend: IBackend;
let fetchFn: ReturnType<typeof vi.fn>;
// The handoff screen's pending checks. They are held here, not left to run on a real timer, so
// each test decides when a check happens and none outlives its test.
let pendingChecks: (() => void)[];
let page: ReturnType<typeof createVerificationPage> | undefined;
let navigate: ReturnType<typeof vi.fn>;

const openPage = async (address: string, returnUrl?: string) => {
  window.history.replaceState(null, '', address.startsWith('/') ? address : `/${address}`);
  page = createVerificationPage({ apiUrl: '/api/v1', returnUrl, navigate });
  await page.start();

  return page;
};

const heading = () => screen.findByRole('heading');
const flowCallbacks = () => (mount.mock.calls[0][0] as { callbacks: IFlowCallbacks }).callbacks;
const usePhone = () => vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(PHONE);
const useTouchScreen = () => {
  Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
};

const runPendingCheck = () => {
  const check = pendingChecks.shift();

  expect(check).toBeDefined();
  check?.();
};

beforeEach(() => {
  backend = { user: () => json(200, { id: 'user' }), documents: () => json(200, []) };
  fetchFn = vi.fn((url: RequestInfo | URL) =>
    Promise.resolve(String(url).endsWith('/user') ? backend.user() : backend.documents()),
  );
  vi.stubGlobal('fetch', fetchFn);
  mount.mockClear();
  (notifyHost as unknown as ReturnType<typeof vi.fn>).mockClear();
  navigate = vi.fn();
  document.body.replaceChildren();
  window.sessionStorage.clear();
  openedBy('navigate');

  const realSetTimeout = window.setTimeout.bind(window);

  pendingChecks = [];
  vi.spyOn(window, 'setTimeout').mockImplementation(((
    handler: () => void,
    delay?: number,
    ...rest: unknown[]
  ) => {
    if (delay !== HANDOFF_POLL_MS) return realSetTimeout(handler, delay, ...rest);

    pendingChecks.push(handler);

    return 0;
  }) as typeof window.setTimeout);
});

afterEach(() => {
  page?.destroy();
  page = undefined;
  currentStepId.set('welcome');
  currentLanguage.set('en');
  configuration.update(current => ({
    ...current,
    endUserInfo: { ...current.endUserInfo, language: undefined },
  }));
  vi.stubGlobal('fetch', realFetch);
  Reflect.deleteProperty(globalThis, 'ReactNativeWebView');
  Reflect.deleteProperty(globalThis, 'matchMedia');
  Reflect.deleteProperty(window.navigator, 'maxTouchPoints');
  Reflect.deleteProperty(window.performance, 'getEntriesByType');
  vi.restoreAllMocks();
});

describe('verification page', () => {
  it('rejects a link without a token and never calls the backend', async () => {
    await openPage('');

    expect(await heading()).toHaveTextContent("This link doesn't work");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
    expect(hostEvents()).toEqual(['link-unusable']);
  });

  it('sends the token only in the Authorization header', async () => {
    await openPage(`#t=${TOKEN}`);
    await heading();

    expect(fetchFn).toHaveBeenCalledTimes(2);
    fetchFn.mock.calls.forEach(([url, init]) => {
      expect(String(url)).toMatch(/^\/api\/v1\/collection-flow\/(user|documents)$/);
      expect(init).toEqual({ headers: { Authorization: `Bearer ${TOKEN}` } });
    });
  });

  it('takes the token out of the address and still finds it after a reload', async () => {
    const first = await openPage(`/verify?b_lang=en#t=${TOKEN}`);

    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe('/verify?b_lang=en');
    expect(await heading()).toHaveTextContent('Continue on your phone');

    // A reload: a new page at the address the first one left behind.
    first.destroy();
    fetchFn.mockClear();
    openedBy('reload');
    page = createVerificationPage({ apiUrl: '/api/v1', navigate });
    await page.start();

    expect(await heading()).toHaveTextContent('Continue on your phone');
    expect(fetchFn.mock.calls[0][1]).toEqual({ headers: { Authorization: `Bearer ${TOKEN}` } });
  });

  it('does not continue the previous verification when the page is opened without a link', async () => {
    const first = await openPage(`#t=${TOKEN}`);

    await heading();
    first.destroy();
    fetchFn.mockClear();
    // An app loading the bare address into the web view the previous user verified in.
    page = createVerificationPage({ apiUrl: '/api/v1', navigate });
    await page.start();

    expect(await heading()).toHaveTextContent("This link doesn't work");
    expect(fetchFn).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
  });

  it('says so when the link has expired', async () => {
    backend.user = () => json(401, { message: 'Token has expired' });
    await openPage(`#t=${TOKEN}`);

    expect(await heading()).toHaveTextContent('This link has expired');
    expect(mount).not.toHaveBeenCalled();
    expect(hostEvents()).toEqual(['link-unusable']);
  });

  it('does not start the flow again once the verification is submitted', async () => {
    usePhone();
    backend.documents = () => json(200, submittedDocuments);
    await openPage(`#t=${TOKEN}`);

    expect(await heading()).toHaveTextContent('Photos submitted');
    expect(mount).not.toHaveBeenCalled();
    expect(hostEvents()).toEqual(['submitted']);
  });

  it('lets the user start over after an upload that stopped half way', async () => {
    usePhone();
    backend.documents = () => json(200, photos);
    await openPage(`#t=${TOKEN}`);

    expect(mount).toHaveBeenCalledTimes(1);
    expect(hostEvents()).toEqual(['loaded']);
  });

  it('offers a retry when the backend cannot be reached', async () => {
    backend.user = () => json(503, {});
    await openPage(`#t=${TOKEN}`);

    expect(await heading()).toHaveTextContent("Can't connect");
    expect(hostEvents()).toEqual([]);

    backend.user = () => json(200, { id: 'user' });
    await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // The notice gives way to a loader at once, so the button cannot be pressed twice.
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading')).toHaveTextContent('Continue on your phone'),
    );
  });

  it('starts the flow once when started twice at the same time', async () => {
    usePhone();
    window.history.replaceState(null, '', `/#t=${TOKEN}`);
    page = createVerificationPage({ apiUrl: '/api/v1', navigate });

    await Promise.all([page.start(), page.start()]);

    expect(mount).toHaveBeenCalledTimes(1);
    expect(hostEvents()).toEqual(['loaded']);
  });

  it('shows nothing when it is removed while starting', async () => {
    usePhone();
    window.history.replaceState(null, '', `/#t=${TOKEN}`);
    page = createVerificationPage({ apiUrl: '/api/v1', navigate });

    const starting = page.start();

    page.destroy();
    await starting;

    expect(mount).not.toHaveBeenCalled();
    expect(document.body).toBeEmptyDOMElement();
    expect(hostEvents()).toEqual([]);
  });

  describe('runs the flow straight away', () => {
    const expectFlow = () => {
      expect(mount).toHaveBeenCalledTimes(1);
      expect(mount.mock.calls[0][0]).toMatchObject({ flowName: 'kyc' });
      expect(screen.queryByRole('heading')).toBeNull();
      expect(pendingChecks).toHaveLength(0);
      expect(hostEvents()).toEqual(['loaded']);
    };

    it('on a phone', async () => {
      usePhone();
      await openPage(`#t=${TOKEN}`);

      expectFlow();
    });

    it('on a tablet that reports a desktop browser', async () => {
      useTouchScreen();
      await openPage(`#t=${TOKEN}`);

      expectFlow();
    });

    it('inside a mobile app, whatever browser it reports', async () => {
      vi.stubGlobal('ReactNativeWebView', { postMessage: vi.fn() });
      await openPage(`#t=${TOKEN}`);

      expectFlow();
    });

    it('when the link is too long for a QR code', async () => {
      await openPage(`/${'verify/'.repeat(25)}#t=${TOKEN}`);

      expectFlow();
    });
  });

  describe('on a desktop', () => {
    it('is not mistaken for a tablet because it has a touch screen', async () => {
      Object.defineProperty(window.navigator, 'maxTouchPoints', { configurable: true, value: 10 });
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      await openPage(`#t=${TOKEN}`);

      expect(await heading()).toHaveTextContent('Continue on your phone');
    });

    it('shows the link as a QR code and lets the user stay on this device', async () => {
      await openPage(`#t=${TOKEN}`);

      expect(await heading()).toHaveTextContent('Continue on your phone');
      expect(
        screen.getByRole('img', { name: 'QR code that opens this verification on your phone' }),
      ).toBeInTheDocument();
      expect(mount).not.toHaveBeenCalled();

      await fireEvent.click(screen.getByRole('button', { name: 'Continue on this device' }));

      expect(mount).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('heading')).toBeNull();
      expect(pendingChecks).toHaveLength(1);
      expect(hostEvents()).toEqual(['loaded']);

      // The check that was already scheduled finds another screen and stops.
      runPendingCheck();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(pendingChecks).toHaveLength(0);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('notices when the verification is finished on the phone', async () => {
      await openPage(`#t=${TOKEN}`);
      await heading();
      expect(pendingChecks).toHaveLength(1);

      // Photos are arriving but the phone is not done: the code stays.
      backend.documents = () => json(200, photos);
      runPendingCheck();
      await waitFor(() => expect(pendingChecks).toHaveLength(1));
      expect(screen.getByRole('heading')).toHaveTextContent('Continue on your phone');
      expect(hostEvents()).toEqual([]);

      backend.documents = () => json(200, submittedDocuments);
      runPendingCheck();

      await waitFor(() =>
        expect(screen.getByRole('heading')).toHaveTextContent('Photos submitted'),
      );
      expect(screen.queryByRole('img', { name: /QR code/ })).toBeNull();
      expect(pendingChecks).toHaveLength(0);
      expect(hostEvents()).toEqual(['submitted']);
    });

    it('keeps checking through a connection problem', async () => {
      await openPage(`#t=${TOKEN}`);
      await heading();

      backend.user = () => json(502, {});
      runPendingCheck();

      await waitFor(() => expect(pendingChecks).toHaveLength(1));
      expect(screen.getByRole('heading')).toHaveTextContent('Continue on your phone');
    });

    it('asks the backend nothing while the tab is in the background', async () => {
      await openPage(`#t=${TOKEN}`);
      await heading();
      fetchFn.mockClear();

      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

      runPendingCheck();
      await waitFor(() => expect(pendingChecks).toHaveLength(1));
      expect(fetchFn).not.toHaveBeenCalled();

      hidden.mockReturnValue(false);
      runPendingCheck();
      await waitFor(() => expect(pendingChecks).toHaveLength(1));
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('stops checking after half an hour', async () => {
      await openPage(`#t=${TOKEN}`);
      await heading();
      fetchFn.mockClear();

      const now = Date.now();

      vi.spyOn(Date, 'now').mockReturnValue(now + 29 * 60 * 1000);
      runPendingCheck();
      await waitFor(() => expect(pendingChecks).toHaveLength(1));

      vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 60 * 1000);
      fetchFn.mockClear();
      runPendingCheck();
      await new Promise(resolve => setTimeout(resolve, 20));

      expect(fetchFn).not.toHaveBeenCalled();
      expect(pendingChecks).toHaveLength(0);
      expect(screen.getByRole('heading')).toHaveTextContent('Continue on your phone');
      // The screen no longer promises to update by itself.
      expect(screen.queryByText(/This page updates/)).toBeNull();
      expect(await screen.findByText(/Reload this page to see the result/)).toBeInTheDocument();
    });

    it('ignores a late answer after the user chose to stay on this device', async () => {
      await openPage(`#t=${TOKEN}`);
      await heading();

      backend.documents = () => json(200, submittedDocuments);
      runPendingCheck();
      await fireEvent.click(screen.getByRole('button', { name: 'Continue on this device' }));
      await new Promise(resolve => setTimeout(resolve, 20));

      expect(screen.queryByRole('heading')).toBeNull();
      expect(pendingChecks).toHaveLength(0);
      expect(hostEvents()).toEqual(['loaded']);
    });
  });

  describe('after the flow', () => {
    it('reports the upload and the last button to the host app', async () => {
      usePhone();
      await openPage(`#t=${TOKEN}`);

      currentStepId.set('check-document');
      expect(hostEvents()).toEqual(['loaded']);

      currentStepId.set('final');
      expect(hostEvents()).toEqual(['loaded', 'submitted']);
      expect(unmount()).not.toHaveBeenCalled();

      flowCallbacks().onFlowComplete();

      expect(hostEvents()).toEqual(['loaded', 'submitted', 'closed']);
      expect(await heading()).toHaveTextContent('Photos submitted');
      // The flow is removed, so it cannot react to anything later.
      expect(unmount()).toHaveBeenCalledTimes(1);
      expect(navigate).not.toHaveBeenCalled();
    });

    it('returns to the configured address from the last button', async () => {
      usePhone();
      await openPage(`#t=${TOKEN}`, 'lydiaone://kyc-done');

      flowCallbacks().onFlowComplete();

      expect(navigate).toHaveBeenCalledWith('lydiaone://kyc-done');
      expect(hostEvents()).toEqual(['loaded', 'closed']);
      expect(screen.queryByRole('heading')).toBeNull();
    });

    it('offers to start over when the upload fails', async () => {
      usePhone();
      await openPage(`#t=${TOKEN}`);

      flowCallbacks().onFlowError();

      expect(await heading()).toHaveTextContent("We couldn't send your photos");
      expect(unmount()).toHaveBeenCalledTimes(1);
      expect(hostEvents()).toEqual(['loaded']);

      // A step change in the flow that was just removed is no longer reported.
      currentStepId.set('final');
      expect(hostEvents()).toEqual(['loaded']);
      currentStepId.set('welcome');

      await fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
      expect(hostEvents()).toEqual(['loaded', 'loaded']);
      // The flow that replaced it stays.
      expect(unmount(0)).toHaveBeenCalledTimes(1);
      expect(unmount(1)).not.toHaveBeenCalled();
    });
  });

  describe('language', () => {
    const useLanguage = (language: string) =>
      configuration.update(current => ({
        ...current,
        endUserInfo: { ...current.endUserInfo, language },
      }));

    it('shows its own screens in the language of the flow', async () => {
      useLanguage('fr');
      await openPage('');

      expect(await heading()).toHaveTextContent('Ce lien ne fonctionne pas');
    });

    it('falls back to English for a language it does not have', async () => {
      useLanguage('xx');
      await openPage('');

      expect(await heading()).toHaveTextContent("This link doesn't work");
      expect(document.body).not.toHaveTextContent('Missing translation');
    });
  });
});
