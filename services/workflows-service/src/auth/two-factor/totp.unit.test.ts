import {
  findTotpStep,
  fromBase32,
  generateTotpSecret,
  toBase32,
  toOtpauthUri,
  totpCode,
  totpStepAt,
} from './totp';

// RFC 6238, appendix B: the SHA-1 secret and the last six digits of its eight-digit codes.
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');
const RFC_CODES: Array<[number, string]> = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
];

describe('totp', () => {
  it('makes the codes of RFC 6238', () => {
    for (const [seconds, code] of RFC_CODES) {
      expect(totpCode(RFC_SECRET, totpStepAt(seconds * 1000))).toBe(code);
    }
  });

  it('reads and writes base32 as authenticator apps do', () => {
    expect(toBase32(RFC_SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(fromBase32('gezd gnbv gy3t qojq gezd gnbv gy3t qojq==')).toEqual(RFC_SECRET);
    expect(() => fromBase32('NOT-BASE32!')).toThrow('not base32');

    const secret = generateTotpSecret();

    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(toBase32(fromBase32(secret))).toBe(secret);
    expect(generateTotpSecret()).not.toBe(secret);
  });

  describe('findTotpStep', () => {
    const secret = toBase32(RFC_SECRET);
    const now = 1111111111 * 1000;
    const step = totpStepAt(now);
    const codeAt = (offset: number) => totpCode(RFC_SECRET, step + offset);

    it('takes the code of now and of the steps next to it', () => {
      expect(findTotpStep(secret, codeAt(0), { now })).toBe(step);
      expect(findTotpStep(secret, codeAt(-1), { now })).toBe(step - 1);
      expect(findTotpStep(secret, codeAt(1), { now })).toBe(step + 1);
    });

    it('refuses older and later codes', () => {
      expect(findTotpStep(secret, codeAt(-2), { now })).toBeNull();
      expect(findTotpStep(secret, codeAt(2), { now })).toBeNull();
    });

    it('takes a code once', () => {
      expect(findTotpStep(secret, codeAt(0), { now, lastStep: step })).toBeNull();
      expect(findTotpStep(secret, codeAt(-1), { now, lastStep: step })).toBeNull();
      expect(findTotpStep(secret, codeAt(1), { now, lastStep: step })).toBe(step + 1);
      expect(findTotpStep(secret, codeAt(0), { now, lastStep: step - 1 })).toBe(step);
    });

    it('refuses what is not six digits', () => {
      for (const code of ['', '12345', '1234567', '12345a', ` ${codeAt(0)}`, `${codeAt(0)}0`]) {
        expect(findTotpStep(secret, code, { now })).toBeNull();
      }
    });

    it('refuses the code of another secret', () => {
      expect(findTotpStep(generateTotpSecret(), codeAt(0), { now })).toBeNull();
    });
  });

  it('makes the address authenticator apps read', () => {
    const uri = new URL(
      toOtpauthUri({ issuer: 'KYC Back Office', account: 'a.b+c@example.com', secret: 'ABC234' }),
    );

    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(decodeURIComponent(uri.pathname)).toBe('/KYC Back Office:a.b+c@example.com');
    expect(Object.fromEntries(uri.searchParams)).toEqual({
      secret: 'ABC234',
      issuer: 'KYC Back Office',
      algorithm: 'SHA1',
      digits: '6',
      period: '30',
    });
  });
});
