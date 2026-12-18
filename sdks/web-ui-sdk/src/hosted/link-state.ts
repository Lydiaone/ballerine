// What a verification link can still be used for, according to the backend.

export const LinkStates = {
  /** The link is valid and the verification has not been handed in yet. */
  OPEN: 'open',
  /** The verification was handed in through this link, which no longer opens it. */
  SUBMITTED: 'submitted',
  EXPIRED: 'expired',
  /** No token in the link, the backend does not know it, or a newer link replaced it. */
  INVALID: 'invalid',
  /** The backend could not be reached or answered with an error. */
  UNREACHABLE: 'unreachable',
} as const;

export type TLinkState = (typeof LinkStates)[keyof typeof LinkStates];

/** A document a reviewer asked the person to photograph again. */
export interface IRetake {
  /** The kind of document, such as passport. */
  document: string;
  /** What the reviewer wrote for the person, if anything. */
  reason?: string;
}

export interface ILinkStatus {
  state: TLinkState;
  /** Where to send the person once they are done, if the verification was created with one. */
  returnUrl?: string;
  /** Set when a reviewer sent the verification back for new photos. */
  retake?: IRetake[];
  /** For an open link: whether the person agreed already to the photos being taken. */
  consent?: boolean;
  /** The wording they agreed to, as the page named it. */
  consentVersion?: string;
  /** Where the person can read how their data is handled. */
  privacyNoticeUrl?: string;
}

export interface ILinkStatusRequest {
  linkStateEndpoint: string;
  authorizationHeader: string;
  fetchFn?: typeof fetch;
}

const EXPIRED_MESSAGE = 'Token has expired';
const REPORTED_STATES: TLinkState[] = [LinkStates.OPEN, LinkStates.SUBMITTED];
// Addresses that run code or show local content on this page's own address.
const UNSAFE_PROTOCOLS = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'];

/**
 * A return address the page may open: a full address that leads somewhere else. The backend
 * only stores addresses from its allow-list; this check is the page's own.
 */
export const toSafeReturnUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || !value) return undefined;

  try {
    return UNSAFE_PROTOCOLS.includes(new URL(value).protocol) ? undefined : value;
  } catch {
    return undefined;
  }
};

const MAX_RETAKES = 20;
const MAX_KIND_LENGTH = 64;
const MAX_REASON_LENGTH = 300;

/** A privacy notice address the page may link to: an https one, nothing else. */
export const toPrivacyNoticeUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;

  try {
    return new URL(value).protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Tells the backend the person agreed to the consent of this wording. Whether that worked;
 * photos are refused without it.
 */
export const sendConsent = async ({
  consentEndpoint,
  authorizationHeader,
  version,
  fetchFn = fetch,
}: {
  consentEndpoint: string;
  authorizationHeader: string;
  version: string;
  fetchFn?: typeof fetch;
}) => {
  try {
    const response = await fetchFn(consentEndpoint, {
      method: 'POST',
      headers: { Authorization: authorizationHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ version }),
    });

    return response.ok;
  } catch {
    return false;
  }
};

/** The retake requests in a backend answer, or undefined when it holds none. */
export const toRetakes = (value: unknown): IRetake[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  const retakes = value
    .filter(
      (entry): entry is { document: string; reason?: unknown } =>
        typeof entry === 'object' && entry !== null && typeof entry.document === 'string',
    )
    .slice(0, MAX_RETAKES)
    .map(({ document, reason }) => {
      const text =
        typeof reason === 'string'
          ? reason
              // Control characters, and the ones that turn the direction of the text round.
              // eslint-disable-next-line no-control-regex
              .replace(
                /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g,
                ' ',
              )
              .trim()
              .slice(0, MAX_REASON_LENGTH)
          : '';

      return { document: document.slice(0, MAX_KIND_LENGTH), ...(text && { reason: text }) };
    });

  return retakes.length ? retakes : undefined;
};

export const getLinkStatus = async ({
  linkStateEndpoint,
  authorizationHeader,
  fetchFn = fetch,
}: ILinkStatusRequest): Promise<ILinkStatus> => {
  try {
    const response = await fetchFn(linkStateEndpoint, {
      headers: { Authorization: authorizationHeader },
      cache: 'no-store',
    });
    const body = (await response.json().catch(() => null)) as {
      message?: string;
      state?: TLinkState;
      returnUrl?: unknown;
      retake?: unknown;
      consent?: unknown;
      consentVersion?: unknown;
      privacyNoticeUrl?: unknown;
    } | null;

    if (response.status === 401) {
      return {
        state: body?.message === EXPIRED_MESSAGE ? LinkStates.EXPIRED : LinkStates.INVALID,
      };
    }

    if (!response.ok || !body?.state || !REPORTED_STATES.includes(body.state)) {
      return { state: LinkStates.UNREACHABLE };
    }

    const isOpen = body.state === LinkStates.OPEN;

    return {
      state: body.state,
      returnUrl: toSafeReturnUrl(body.returnUrl),
      // Only an open link is one the person can still take photos through.
      retake: isOpen ? toRetakes(body.retake) : undefined,
      ...(isOpen && {
        consent: body.consent === true,
        consentVersion:
          body.consent === true && typeof body.consentVersion === 'string'
            ? body.consentVersion
            : undefined,
        privacyNoticeUrl: toPrivacyNoticeUrl(body.privacyNoticeUrl),
      }),
    };
  } catch {
    return { state: LinkStates.UNREACHABLE };
  }
};
