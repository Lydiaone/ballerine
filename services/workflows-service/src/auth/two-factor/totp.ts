import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238), as authenticator apps make them: HMAC-SHA1, six digits,
 * a new code every 30 seconds. The secret is shared once, as base32 text or an otpauth:// address.
 */
export const TOTP_STEP_SECONDS = 30;
const DIGITS = 6;
const SECRET_BYTES = 20;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CODE = /^\d{6}$/;

export const toBase32 = (bytes: Buffer) => {
  let bits = 0;
  let value = 0;
  let text = '';

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;

    while (bits >= 5) {
      text += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) text += BASE32[(value << (5 - bits)) & 31];

  return text;
};

/** Accepts the secret as people copy it: any case, with spaces or padding. */
export const fromBase32 = (text: string) => {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const character of clean) {
    const index = BASE32.indexOf(character);

    if (index === -1) throw new Error('A two-factor secret is not base32 text.');

    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
};

export const generateTotpSecret = () => toBase32(randomBytes(SECRET_BYTES));

/** The code for a time step: the number of 30-second steps since 1970. */
export const totpCode = (secret: Buffer, step: number) => {
  const counter = Buffer.alloc(8);

  counter.writeBigUInt64BE(BigInt(step));

  const hmac = createHmac('sha1', secret).update(counter).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0x0f;
  const number = hmac.readUInt32BE(offset) & 0x7fffffff;

  return String(number % 10 ** DIGITS).padStart(DIGITS, '0');
};

export const totpStepAt = (timeInMs: number) => Math.floor(timeInMs / 1000 / TOTP_STEP_SECONDS);

/**
 * The time step a code was made for, when it is the code of now or of the step before or after
 * (a phone's clock may be a little off). A step not later than `lastStep` is refused: a code
 * works once, so one seen over someone's shoulder or in a log is of no use.
 */
export const findTotpStep = (
  secret: string,
  code: string,
  { now = Date.now(), lastStep }: { now?: number; lastStep?: number | null } = {},
): number | null => {
  if (!CODE.test(code)) return null;

  const key = fromBase32(secret);
  const current = totpStepAt(now);
  let found: number | null = null;

  // Every candidate is computed and compared, so the time taken says nothing of which matched.
  for (const step of [current - 1, current, current + 1]) {
    const isMatch = timingSafeEqual(Buffer.from(totpCode(key, step)), Buffer.from(code));
    const isNew = lastStep === null || lastStep === undefined || step > lastStep;

    if (isMatch && isNew && found === null) found = step;
  }

  return found;
};

/** What an authenticator app reads from a QR code, or from the address typed in. */
export const toOtpauthUri = ({
  issuer,
  account,
  secret,
}: {
  issuer: string;
  account: string;
  secret: string;
}) => {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });

  return `otpauth://totp/${label}?${query.toString()}`;
};
