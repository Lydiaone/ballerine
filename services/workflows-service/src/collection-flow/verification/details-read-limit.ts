import { HttpException, HttpStatus } from '@nestjs/common';

/**
 * How often a product's backend may read what one verification holds about the person. Every
 * read is recorded, so a backend that asks in a loop would fill the audit log with entries
 * that say nothing. Far more than an integration needs: a read per status message, and a few
 * more while a reviewer has the case.
 */
export const DETAILS_READ_LIMIT = 60;
export const DETAILS_READ_WINDOW_MS = 60 * 60 * 1000;

export class TooManyDetailsReadsException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(
      `This verification's details were read ${DETAILS_READ_LIMIT} times within an hour. Try again later.`,
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

/**
 * The seconds until the next read is allowed, going by when the last reads within the window
 * were (newest first), or nothing when one is allowed now.
 */
export const getRetryAfterSeconds = (reads: Date[], now = Date.now()) => {
  const oldest = reads[DETAILS_READ_LIMIT - 1];

  if (!oldest) return undefined;

  return Math.max(1, Math.ceil((oldest.getTime() + DETAILS_READ_WINDOW_MS - now) / 1000));
};
