import { decryptFile, encryptFile } from '@/providers/file/file-encryption';

/**
 * A reviewer's two-factor secret as it is kept in the database: encrypted with the first of
 * FILE_ENCRYPTION_KEYS, and bound to the reviewer, so a secret copied onto another account in the
 * database is refused. Without a key (a developer's machine only) it is kept as it is.
 */
const boundTo = (userId: string) => `two-factor-secret:${userId}`;

export const sealTwoFactorSecret = (
  userId: string,
  secret: string,
  processEnv: NodeJS.ProcessEnv = process.env,
) => encryptFile(Buffer.from(secret, 'utf8'), boundTo(userId), processEnv).toString('base64');

export const openTwoFactorSecret = (
  userId: string,
  stored: string,
  processEnv: NodeJS.ProcessEnv = process.env,
) => {
  try {
    return decryptFile(Buffer.from(stored, 'base64'), boundTo(userId), processEnv).toString('utf8');
  } catch {
    throw new Error(
      'A two-factor secret could not be read: it was changed, copied from another account, or ' +
        'encrypted with a key that is no longer in FILE_ENCRYPTION_KEYS.',
    );
  }
};
