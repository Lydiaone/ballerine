// The verification page's Content-Security-Policy. The page loads nothing from other sites (its
// font, face model and MediaPipe runtime are served with it) and sends the photos only to the
// backend, so a browser that runs it refuses any other request: a script slipped into the page,
// or a dependency that starts loading something, can neither reach another site nor send the
// photos anywhere.
//
// It is put into the page as a <meta> tag (see vite.dev.config.ts), so it holds wherever the
// static files are hosted. A <meta> policy cannot say who may frame the page; a server that
// can set headers should add frame-ancestors and the other headers there.

export interface IContentSecurityPolicyOptions {
  /** The backend address the page was built with (VITE_KYC_API_URL); empty for its own origin. */
  apiUrl?: string;
  /** The development server, which also talks to the page over a WebSocket. */
  dev?: boolean;
}

// The origin of an absolute backend address. A relative one is the page's own origin.
const toApiOrigin = (apiUrl: string | undefined) => {
  if (!apiUrl || apiUrl.startsWith('/')) return undefined;

  const url = new URL(apiUrl);

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`VITE_KYC_API_URL must be an http(s) address, not "${apiUrl}".`);
  }

  return url.origin;
};

export const buildContentSecurityPolicy = ({
  apiUrl,
  dev = false,
}: IContentSecurityPolicyOptions) => {
  const apiOrigin = toApiOrigin(apiUrl);
  const directives: Record<string, string[]> = {
    'default-src': ["'none'"],
    // MediaPipe adds its runtime as a script from this origin and compiles WebAssembly.
    'script-src': ["'self'", "'wasm-unsafe-eval'"],
    // Svelte sets styles on elements.
    'style-src': ["'self'", "'unsafe-inline'"],
    // Photos are shown from memory before they are sent.
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", ...(apiOrigin ? [apiOrigin] : []), ...(dev ? ['ws:', 'wss:'] : [])],
    'media-src': ["'self'", 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'object-src': ["'none'"],
  };

  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
};
