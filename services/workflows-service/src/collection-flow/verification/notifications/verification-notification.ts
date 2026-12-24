import { createHmac } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import type { PrismaTransaction } from '@/types';

import { isAwaitingRetake } from '../../submitted-documents';
import {
  toVerificationStatus,
  type TVerificationStatus,
  VerificationStatus,
} from '../verification.consts';

/** The name a product subscribes to, and the `type` of every message it then gets. */
export const STATUS_CHANGED_EVENT = 'verification.status_changed';

export const NotificationState = {
  PENDING: 'pending',
  DELIVERED: 'delivered',
  /** Given up after every retry. */
  FAILED: 'failed',
  /** The product has no address to send it to. */
  SKIPPED: 'skipped',
} as const;

const MAX_RETAKES = 20;
const MAX_REASON_LENGTH = 300;

// How long to wait after each failed try: about a day and a half in all, then the delivery is
// given up. The product can read the status at any time, so nothing is lost with it.
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60, 180, 480, 1440];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export interface IRetake {
  /** The kind of document to photograph again, such as passport. */
  document: string;
  /** What the reviewer wrote for the person, if anything. */
  reason: string | null;
}

/** A reviewer's words as one short line: they are passed on to the product and the person. */
export const toReason = (value: unknown) => {
  if (typeof value !== 'string') return null;

  const reason = value
    // Control characters, and the ones that turn the direction of the text round, which can
    // make a note read as something else where it is shown.
    // eslint-disable-next-line no-control-regex
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g,
      ' ',
    )
    .trim()
    .slice(0, MAX_REASON_LENGTH);

  return reason || null;
};

/** The documents of a case that a reviewer sent back for new photos. */
export const getRetakes = (context: unknown): IRetake[] => {
  const documents = isRecord(context) ? context.documents : undefined;

  return (Array.isArray(documents) ? documents : [])
    .filter(isAwaitingRetake)
    .slice(0, MAX_RETAKES)
    .map(document => {
      const { category, decision } = document as Record<string, unknown>;

      return {
        document: typeof category === 'string' ? category : 'document',
        reason: toReason(isRecord(decision) ? decision.revisionReason : undefined),
      };
    });
};

/**
 * The status a product is told about when a case moves between two states, or null when the
 * move changes nothing for the product, such as the end of the automatic checks.
 */
export const getStatusChange = (
  fromState: string | null | undefined,
  toState: string | null | undefined,
): TVerificationStatus | null => {
  if (!fromState || !toState || fromState === toState) return null;

  const status = toVerificationStatus(toState);

  // A new verification is pending; the product created it and needs no message about that.
  if (status === VerificationStatus.PENDING || status === toVerificationStatus(fromState)) {
    return null;
  }

  return status;
};

/**
 * Records that a verification changed its status, to be sent to the product afterwards (see
 * VerificationNotificationsService).
 *
 * Called with the transaction that stores the new state: the record exists exactly when the
 * change does, and nothing is sent for a change that was rolled back.
 */
export const recordStatusChange = async (
  transaction: PrismaTransaction,
  {
    verificationId,
    projectId,
    fromState,
    toState,
    context,
  }: {
    verificationId: string;
    projectId: string;
    fromState: string | null | undefined;
    toState: string | null | undefined;
    context: unknown;
  },
) => {
  const status = getStatusChange(fromState, toState);

  if (!status) return;

  const now = new Date();
  const details =
    status === VerificationStatus.RESUBMISSION_REQUESTED
      ? ({ retake: getRetakes(context) } as unknown as Prisma.InputJsonValue)
      : undefined;

  await transaction.verificationNotification.create({
    data: {
      workflowRuntimeDataId: verificationId,
      projectId,
      status,
      details,
      // The clock of this process, read while the case is locked, so the records of one case
      // are in the order of its changes. The database's own "now" is when the transaction began.
      createdAt: now,
      nextAttemptAt: now,
    },
  });
};

export interface INotificationPayload {
  id: string;
  type: typeof STATUS_CHANGED_EVENT;
  createdAt: string;
  verification: {
    id: string;
    userId: string | null;
    status: string;
    retake?: IRetake[];
  };
}

/**
 * What a product receives: which verification, whose, and its new status. Nothing a document
 * or a check says about the person is part of it.
 */
export const toPayload = (
  notification: {
    id: string;
    workflowRuntimeDataId: string;
    status: string;
    details: unknown;
    createdAt: Date;
  },
  userId: string | null,
): INotificationPayload => {
  const stored = isRecord(notification.details) ? notification.details.retake : undefined;
  // Written out field by field: the database does not keep the order of a stored object's
  // fields, and nothing but these two is passed on.
  const retake = Array.isArray(stored)
    ? stored.filter(isRecord).map(
        (entry): IRetake => ({
          document: typeof entry.document === 'string' ? entry.document : 'document',
          reason: typeof entry.reason === 'string' ? entry.reason : null,
        }),
      )
    : undefined;

  return {
    id: notification.id,
    type: STATUS_CHANGED_EVENT,
    createdAt: notification.createdAt.toISOString(),
    verification: {
      id: notification.workflowRuntimeDataId,
      userId,
      status: notification.status,
      ...(retake && { retake }),
    },
  };
};

/**
 * The signature header of a message: `t=<seconds>,v1=<hex>`, where the second part is the
 * HMAC-SHA256 of "<seconds>.<body>" with the product's secret. The time is signed too, so a
 * receiver can refuse a recorded message that is played back later.
 */
export const sign = (secret: string, body: string, time: Date) => {
  const seconds = Math.floor(time.getTime() / 1000);
  const signature = createHmac('sha256', secret).update(`${seconds}.${body}`).digest('hex');

  return `t=${seconds},v1=${signature}`;
};

/** When to try again after `failedAttempts` tries, or null when it is time to give up. */
export const getRetryDelayMs = (failedAttempts: number) => {
  const minutes = RETRY_DELAYS_MINUTES[failedAttempts - 1];

  return minutes === undefined ? null : minutes * 60 * 1000;
};
