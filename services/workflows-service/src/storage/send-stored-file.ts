import type { Response } from 'express';
import { unlink } from 'fs/promises';

/**
 * Removes a temporary copy of a stored file: one downloaded from the bucket or from a remote
 * address to be sent or read. A person's photo must not stay behind on the server's disk,
 * outside the bucket's encryption and out of reach of deleting the verification.
 */
export const removeTemporaryCopy = async (
  filePath: string | undefined,
  isTemporaryCopy?: boolean,
) => {
  if (!filePath || !isTemporaryCopy) return;

  await unlink(filePath).catch(() => undefined);
};

/**
 * Sends a stored file (an absolute path) and then removes it if it is a temporary copy, also
 * when sending fails or the reader goes away half way.
 */
export const sendStoredFile = (res: Response, filePath: string, isTemporaryCopy: boolean) =>
  new Promise<void>(resolve => {
    res.sendFile(filePath, error => {
      void removeTemporaryCopy(filePath, isTemporaryCopy).finally(() => {
        if (error && !res.headersSent) {
          const status = (error as { status?: number }).status;

          res.status(status === 404 ? 404 : 500).end();
        }

        resolve();
      });
    });
  });
