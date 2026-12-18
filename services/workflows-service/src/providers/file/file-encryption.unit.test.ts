import { randomBytes } from 'node:crypto';

import { decryptFile, encryptFile, getFileEncryptionKeys } from './file-encryption';

const newKey = () => randomBytes(32).toString('base64');
const env = (value?: string) => ({ FILE_ENCRYPTION_KEYS: value } as NodeJS.ProcessEnv);

const PHOTO = Buffer.from('a photo of a person, as bytes');
const NAME = 'customer/document-1/photo.jpg';

describe('file encryption', () => {
  const key = newKey();
  const on = env(`2026a:${key}`);

  it('gives back what was stored, and stores nothing readable', () => {
    const stored = encryptFile(PHOTO, NAME, on);

    expect(stored.includes(PHOTO)).toBe(false);
    expect(stored.includes(Buffer.from('person'))).toBe(false);
    expect(decryptFile(stored, NAME, on)).toEqual(PHOTO);
  });

  it('handles an empty file and one of 10 MB', () => {
    for (const content of [Buffer.alloc(0), randomBytes(10 * 1024 * 1024)]) {
      expect(decryptFile(encryptFile(content, NAME, on), NAME, on).equals(content)).toBe(true);
    }
  });

  it('stores the same photo differently each time', () => {
    expect(encryptFile(PHOTO, NAME, on).equals(encryptFile(PHOTO, NAME, on))).toBe(false);
  });

  it('refuses a file with any single byte changed', () => {
    const stored = encryptFile(PHOTO, NAME, on);

    for (let index = 0; index < stored.length; index++) {
      const changed = Buffer.from(stored);

      changed[index]! ^= 1;

      expect(() => decryptFile(changed, NAME, on)).toThrow('A stored file');
    }
  });

  it('refuses a file cut off at any length', () => {
    const stored = encryptFile(PHOTO, NAME, on);

    for (let length = 0; length < stored.length; length++) {
      expect(() => decryptFile(stored.subarray(0, length), NAME, on)).toThrow('A stored file');
    }
  });

  it("refuses one person's photo in the place of another's", () => {
    const stored = encryptFile(PHOTO, NAME, on);

    expect(() => decryptFile(stored, 'customer/document-2/photo.jpg', on)).toThrow(
      'changed or moved',
    );
  });

  it('reads files of an older key after a new one was put in front', () => {
    const old = encryptFile(PHOTO, NAME, on);
    const rotated = env(`2027a:${newKey()}, 2026a:${key}`);

    expect(decryptFile(old, NAME, rotated)).toEqual(PHOTO);

    const current = encryptFile(PHOTO, NAME, rotated);

    expect(decryptFile(current, NAME, rotated)).toEqual(PHOTO);
    expect(() => decryptFile(current, NAME, on)).toThrow('not in FILE_ENCRYPTION_KEYS');
  });

  it('refuses a file of another key with the same id', () => {
    const stored = encryptFile(PHOTO, NAME, env(`2026a:${newKey()}`));

    expect(() => decryptFile(stored, NAME, on)).toThrow('changed or moved');
  });

  it('refuses a file that is not encrypted once a key is set', () => {
    expect(() => decryptFile(PHOTO, NAME, on)).toThrow('is not encrypted');
  });

  it('leaves files as they are without a key, but never hands out an encrypted one', () => {
    expect(encryptFile(PHOTO, NAME, env())).toEqual(PHOTO);
    expect(decryptFile(PHOTO, NAME, env(''))).toEqual(PHOTO);
    expect(() => decryptFile(encryptFile(PHOTO, NAME, on), NAME, env())).toThrow(
      'not in FILE_ENCRYPTION_KEYS',
    );
  });

  it.each([
    ['no id', newKey()],
    ['an empty id', `:${newKey()}`],
    ['a short key', `a:${randomBytes(16).toString('base64')}`],
    ['a key in hex', `a:${randomBytes(32).toString('hex')}`],
    ['a trailing comma', `a:${newKey()},`],
    ['the same id twice', `a:${newKey()},a:${newKey()}`],
  ])('refuses settings with %s, without repeating the key', (_, value) => {
    let message = '';

    try {
      getFileEncryptionKeys(env(value));
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('FILE_ENCRYPTION_KEYS');

    for (const part of value.split(/[:,]/).filter(part => part.length > 2)) {
      expect(message).not.toContain(part);
    }
  });
});
