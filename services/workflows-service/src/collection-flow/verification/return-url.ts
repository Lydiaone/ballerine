import { BadRequestException } from '@nestjs/common';

const MAX_LENGTH = 2048;
// Addresses that run code or open local content instead of leading somewhere.
const FORBIDDEN_PROTOCOLS = ['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:'];
const WEB_PROTOCOLS = ['http:', 'https:'];

const refused = (reason: string) => new BadRequestException(`returnUrl is not allowed: ${reason}`);

const parse = (value: string) => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

/** KYC_RETURN_URL_ALLOWLIST: comma-separated addresses, e.g. "https://app.example.com,myapp://". */
export const getReturnUrlAllowList = (value = process.env.KYC_RETURN_URL_ALLOWLIST) =>
  (value ?? '')
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);

// "/kyc" covers "/kyc" and "/kyc/done", not "/kyc-other".
const isUnderPath = (pathname: string, allowedPathname: string) => {
  if (!allowedPathname || allowedPathname === '/') return true;

  const base = allowedPathname.replace(/\/+$/, '');

  return pathname === base || pathname.startsWith(`${base}/`);
};

const isCoveredBy = (url: URL, allowed: URL) => {
  if (url.protocol !== allowed.protocol) return false;

  // A website: the same host and port. An app's own scheme ("myapp://") may name no host.
  if (WEB_PROTOCOLS.includes(allowed.protocol) || allowed.host) {
    if (url.host !== allowed.host) return false;
  }

  return isUnderPath(url.pathname, allowed.pathname);
};

/**
 * Where the verification page sends a person after they hand in their verification, for example
 * a deep link back into the mobile app. The page follows it on its own address, so an address
 * that anyone holding an API key could set freely would let a leaked key turn the page into a
 * redirect to a fake site. Only addresses under an entry of the allow-list are accepted.
 */
export const toAllowedReturnUrl = (value: string, allowList: string[]) => {
  if (value.length > MAX_LENGTH) throw refused(`it is longer than ${MAX_LENGTH} characters.`);

  const url = parse(value);

  if (!url) throw refused('it is not a full address such as https://app.example.com/done.');

  if (FORBIDDEN_PROTOCOLS.includes(url.protocol) || url.username || url.password) {
    throw refused('this kind of address cannot be used.');
  }

  if (!allowList.length) {
    throw refused('no return addresses are configured (KYC_RETURN_URL_ALLOWLIST).');
  }

  const isAllowed = allowList.some(entry => {
    const allowed = parse(entry);

    return allowed !== null && isCoveredBy(url, allowed);
  });

  if (!isAllowed) throw refused('it is not under one of the configured return addresses.');

  return url.href;
};
