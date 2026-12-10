// A verification link carries the end user's token after the "#", for example
// https://kyc.example.com/#t=<token>. Browsers never send that part to a server, so the token
// stays out of access logs and Referer headers.

const TOKEN_PARAM = 't';
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const STORAGE_KEY = 'kyc-link-token';

const validToken = (token: string | null) => (token && TOKEN_PATTERN.test(token) ? token : null);

/** Reads the token from a link's fragment (`location.hash`). */
export const readLinkToken = (hash: string): string | null =>
  validToken(new URLSearchParams(hash.replace(/^#/, '')).get(TOKEN_PARAM));

/** The link to the same page for the given token; `pageUrl` is the page's current address. */
export const buildLink = (pageUrl: string, token: string): string => {
  const url = new URL(pageUrl);

  return `${url.origin}${url.pathname}#${TOKEN_PARAM}=${encodeURIComponent(token)}`;
};

export interface ILinkBrowser {
  location: Pick<Location, 'hash' | 'pathname' | 'search'>;
  history: Pick<History, 'replaceState'>;
  /** Throws on access in some web views when storage is switched off. */
  getStorage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** How the page was opened: "navigate", "reload", "back_forward"; undefined when unknown. */
  getNavigationType: () => string | undefined;
}

const defaultBrowser: ILinkBrowser = {
  location: window.location,
  history: window.history,
  getStorage: () => window.sessionStorage,
  getNavigationType: () =>
    (window.performance?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming)?.type,
};

// The page showing again in the same tab; opening an address is "navigate".
const RETURNING_NAVIGATIONS = ['reload', 'back_forward'];

const hasTokenParam = (hash: string) =>
  new URLSearchParams(hash.replace(/^#/, '')).has(TOKEN_PARAM);

/**
 * Takes the token out of the page's address and keeps it for this tab only, so it does not stay
 * in the address bar, the browser history or a synced history on another device. A reload finds
 * it in the tab's session storage.
 *
 * The kept token is used only when the same page shows again (reload, back, forward). An address
 * opened without a usable token gets none: an app that reuses one web view for several users
 * would otherwise continue the previous user's verification. Where the tab cannot keep the token,
 * or the browser does not say how the page was opened, the address is left alone, which keeps
 * reloads working.
 */
export const takeLinkToken = (browser: ILinkBrowser = defaultBrowser): string | null => {
  const fromLink = readLinkToken(browser.location.hash);

  try {
    const navigationType = browser.getNavigationType();

    if (!navigationType) return fromLink;

    const storage = browser.getStorage();

    if (!fromLink) {
      const returning =
        RETURNING_NAVIGATIONS.includes(navigationType) && !hasTokenParam(browser.location.hash);
      const kept = returning ? validToken(storage.getItem(STORAGE_KEY)) : null;

      if (!kept) storage.removeItem(STORAGE_KEY);

      return kept;
    }

    storage.setItem(STORAGE_KEY, fromLink);
    browser.history.replaceState(
      null,
      '',
      `${browser.location.pathname}${browser.location.search}`,
    );
  } catch {
    // No session storage: the token stays in the address.
  }

  return fromLink;
};
