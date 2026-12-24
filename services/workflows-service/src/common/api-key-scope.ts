/**
 * What a customer's API key opens.
 *
 * Ballerine's integration API lets the holder of an API key write a case directly: set its
 * state, send it any event, replace its context, make a token for it. That suits a trusted
 * back-end building its own flows, and it means a leaked key can mark a person as verified
 * without photos or a reviewer. Identity verification needs none of it, so an API key is
 * accepted only on the verification API (src/collection-flow/verification) unless
 * LEGACY_INTEGRATION_API_ENABLED=true. Everywhere else a request with a key is treated as a
 * request without one.
 */
export const isLegacyIntegrationApiEnabled = () =>
  process.env.LEGACY_INTEGRATION_API_ENABLED === 'true';

// Spelled out, so nothing that only starts like the verification API passes: no "..", no
// encoded characters, no further segments.
const VERIFICATION_API =
  /^\/api\/v1\/external\/verifications(\/[A-Za-z0-9_-]{1,64}(\/(link|details))?)?\/?$/;

/** Whether an API key counts for a request to this address (path and query, as received). */
export const isOpenToApiKey = (originalUrl: string) =>
  isLegacyIntegrationApiEnabled() || VERIFICATION_API.test(originalUrl.split('?')[0] ?? '');
