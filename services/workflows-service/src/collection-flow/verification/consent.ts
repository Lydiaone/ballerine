/**
 * The person's consent to their photos being taken, read and compared, as kept in a case:
 * context.metadata.consent. Given on the verification page before the camera starts, and needed
 * for any photo to be taken in (see CollectionFlowDocumentsService).
 */
export interface IConsent {
  /** When it was given, by the server's clock. */
  givenAt: string;
  /** Which wording the person agreed to, as the page names it, such as 2026-12-11. */
  version: string;
}

/** What a version of the wording may be called. */
export const CONSENT_VERSION_PATTERN = /^[a-z0-9][a-z0-9.-]{0,31}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The consent kept in a case's context, if there is a valid one. */
export const getConsent = (context: unknown): IConsent | undefined => {
  const metadata = isRecord(context) ? context.metadata : undefined;
  const consent = isRecord(metadata) ? metadata.consent : undefined;

  if (
    !isRecord(consent) ||
    typeof consent.givenAt !== 'string' ||
    Number.isNaN(Date.parse(consent.givenAt)) ||
    typeof consent.version !== 'string' ||
    !CONSENT_VERSION_PATTERN.test(consent.version)
  ) {
    return undefined;
  }

  return { givenAt: consent.givenAt, version: consent.version };
};

/** The context with the consent in it, everything else as it was. */
export const withConsent = (context: unknown, consent: IConsent) => {
  const base = isRecord(context) ? context : {};
  const metadata = isRecord(base.metadata) ? base.metadata : {};

  return { ...base, metadata: { ...metadata, consent } };
};

export const CONSENT_MISSING_MESSAGE =
  'The person has not agreed yet to the photos being taken and compared.';
