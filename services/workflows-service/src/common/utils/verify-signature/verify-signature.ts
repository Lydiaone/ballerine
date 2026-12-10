import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies a signature against a payload and key.
 */
export const verifySignature = ({
  payload,
  key,
  signature,
}: {
  payload: unknown;
  key: string;
  signature: string;
}) => {
  // The whole value must be the signature: Buffer.from stops at the first character that is not
  // hex, so a signature followed by anything else would otherwise pass.
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;

  const expected = createHmac('sha256', key)
    .update(Buffer.from(JSON.stringify(payload), 'utf8'))
    .digest();
  const given = Buffer.from(signature, 'hex');

  // Compared in constant time, so the response time says nothing about the expected value.
  return given.length === expected.length && timingSafeEqual(given, expected);
};
