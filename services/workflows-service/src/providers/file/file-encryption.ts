import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Encrypts what is stored in the bucket, so that reading the bucket (a leaked access key, a wrong
 * bucket setting, the storage provider itself) yields nothing without this service's key.
 *
 * AES-256-GCM, which also refuses a file that was changed. The file's name in the bucket is part
 * of what is checked: one person's photo put in the place of another's is refused as well. A
 * file can therefore not be renamed in the bucket; a copy of the bucket keeps its names and works.
 *
 * A stored file is: marker (8 bytes), length of the key's id (1), the key's id, IV (12), tag (16),
 * encrypted content.
 */
const ALGORITHM = 'aes-256-gcm';
const MARKER = Buffer.from('KYCFILE1', 'latin1');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
// 32 bytes in base64, as `openssl rand -base64 32` prints them.
const KEY_BASE64 = /^[A-Za-z0-9+/]{43}=$/;

interface IEncryptionKey {
  id: string;
  key: Buffer;
}

/**
 * The keys in FILE_ENCRYPTION_KEYS: `id:key`, separated by commas. The first one encrypts; all of
 * them decrypt, so a key is replaced by putting a new one in front and keeping the old one.
 *
 * The messages of its errors never hold a key.
 */
export const getFileEncryptionKeys = (processEnv: NodeJS.ProcessEnv): IEncryptionKey[] => {
  const value = processEnv.FILE_ENCRYPTION_KEYS?.trim();

  if (!value) return [];

  const keys = value.split(',').map((entry, index) => {
    const [id = '', key = '', ...rest] = entry.trim().split(':');

    if (rest.length || !KEY_ID.test(id) || !KEY_BASE64.test(key)) {
      throw new Error(
        `FILE_ENCRYPTION_KEYS: entry ${index + 1} is not "id:key" with a key of 32 bytes in base64`,
      );
    }

    return { id, key: Buffer.from(key, 'base64') };
  });

  if (new Set(keys.map(({ id }) => id)).size !== keys.length) {
    throw new Error('FILE_ENCRYPTION_KEYS: two entries have the same id');
  }

  return keys;
};

export const isFileEncryptionOn = (processEnv: NodeJS.ProcessEnv) =>
  getFileEncryptionKeys(processEnv).length > 0;

const toCheckedData = (header: Buffer, fileNameInBucket: string) =>
  Buffer.concat([header, Buffer.from(fileNameInBucket, 'utf8')]);

const isEncrypted = (stored: Buffer) => stored.subarray(0, MARKER.length).equals(MARKER);

/** The content as it is to be stored: encrypted, or as it is when no key is configured. */
export const encryptFile = (
  content: Buffer,
  fileNameInBucket: string,
  processEnv: NodeJS.ProcessEnv,
): Buffer => {
  const [current] = getFileEncryptionKeys(processEnv);

  if (!current) return content;

  const header = Buffer.concat([
    MARKER,
    Buffer.from([current.id.length]),
    Buffer.from(current.id, 'latin1'),
  ]);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, current.key, iv, { authTagLength: TAG_LENGTH });

  cipher.setAAD(toCheckedData(header, fileNameInBucket));

  const encrypted = Buffer.concat([cipher.update(content), cipher.final()]);

  return Buffer.concat([header, iv, cipher.getAuthTag(), encrypted]);
};

/**
 * The content of a stored file. Throws when it was changed, moved, or encrypted with a key that is
 * not configured. With a key configured, a file that is not encrypted is refused too: it was not
 * put there by this service, and serving it would let whoever can write to the bucket replace a
 * person's photo.
 */
export const decryptFile = (
  stored: Buffer,
  fileNameInBucket: string,
  processEnv: NodeJS.ProcessEnv,
): Buffer => {
  const keys = getFileEncryptionKeys(processEnv);

  if (!isEncrypted(stored)) {
    if (keys.length) throw new Error('A stored file is not encrypted, so it is not used.');

    return stored;
  }

  const idStart = MARKER.length + 1;
  const ivStart = idStart + (stored[MARKER.length] ?? 0);
  const tagStart = ivStart + IV_LENGTH;
  const contentStart = tagStart + TAG_LENGTH;

  if (stored.length < contentStart) throw new Error('A stored file is cut off.');

  const keyId = stored.subarray(idStart, ivStart).toString('latin1');
  const key = keys.find(({ id }) => id === keyId)?.key;

  if (!key) {
    throw new Error('A stored file is encrypted with a key that is not in FILE_ENCRYPTION_KEYS.');
  }

  const decipher = createDecipheriv(ALGORITHM, key, stored.subarray(ivStart, tagStart), {
    authTagLength: TAG_LENGTH,
  });

  decipher.setAAD(toCheckedData(stored.subarray(0, ivStart), fileNameInBucket));
  decipher.setAuthTag(stored.subarray(tagStart, contentStart));

  try {
    return Buffer.concat([decipher.update(stored.subarray(contentStart)), decipher.final()]);
  } catch {
    throw new Error('A stored file was changed or moved in the bucket, so it is not used.');
  }
};
