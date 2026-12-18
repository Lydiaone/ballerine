import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import type { VerificationNotification } from '@prisma/client';

import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';

import {
  getRetryDelayMs,
  NotificationState,
  sign,
  STATUS_CHANGED_EVENT,
  toPayload,
} from './verification-notification';
import {
  DeliveryError,
  isLocalDestinationAllowed,
  postJson,
  toDestination,
} from './webhook-destination';

// How often records that are due are looked for. A product hears of a change within this time.
const POLL_INTERVAL_MS = 10 * 1000;
const BATCH = 20;
const REQUEST_TIMEOUT_MS = 10 * 1000;
// While a record is being sent, no other instance takes it. Longer than a try can last.
const LEASE_MS = 2 * 60 * 1000;
// How long a record waits before it is looked at again while an earlier one of its case is tried.
const WAIT_FOR_EARLIER_MS = 30 * 1000;
// A shorter secret is taken for a mistake in the configuration, and nothing is signed with it.
const MIN_SECRET_LENGTH = 16;

/**
 * Where the product's signing secret is kept, in the customer's authenticationConfiguration.
 *
 * Its own field on purpose: Ballerine's older webhooks send their secret (webhookSharedSecret)
 * in clear text in a header, to addresses a workflow's configuration can name, and hand it to
 * workflow plugins. Whoever saw that one could sign a status message of their own.
 */
export const SECRET_FIELD = 'verificationWebhookSecret';

export const SIGNATURE_HEADER = 'X-Verification-Signature';
export const EVENT_ID_HEADER = 'X-Verification-Event-Id';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The address a product subscribed with for status changes; the first one if there are several. */
const getSubscribedAddress = (subscriptions: unknown) => {
  const subscription = (Array.isArray(subscriptions) ? subscriptions : []).find(
    entry =>
      isRecord(entry) &&
      entry.type === 'webhook' &&
      Array.isArray(entry.events) &&
      entry.events.includes(STATUS_CHANGED_EVENT),
  );

  return isRecord(subscription) ? subscription.url : undefined;
};

/**
 * Tells a product that one of its verifications changed status.
 *
 * Every change is recorded with the change itself (see recordStatusChange). This service sends
 * the records: a signed POST to the address the product subscribed with, tried again with
 * growing pauses when it fails, and given up after about a day and a half. Each record keeps
 * what became of it. The message holds the verification's id, the product's own id of the person
 * and the status; nothing read from a document.
 *
 * The changes of one verification are sent in their order: a later one waits while an earlier
 * one is still being tried.
 */
@Injectable()
export class VerificationNotificationsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private delivering = false;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly logger: AppLoggerService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;

    if (isLocalDestinationAllowed()) {
      this.logger.warn(
        'KYC_WEBHOOK_ALLOW_LOCAL is on: status messages may go to private addresses and over ' +
          'plain http. Not for production.',
      );
    }

    this.timer = setInterval(() => void this.deliverDue(), POLL_INTERVAL_MS);
    // The timer alone does not keep a process alive, for example a script that loads the app.
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Sends every record that is due. Never throws. */
  async deliverDue() {
    if (this.delivering) return;

    this.delivering = true;

    try {
      const due = await this.prismaService.verificationNotification.findMany({
        where: { state: NotificationState.PENDING, nextAttemptAt: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        take: BATCH,
      });

      for (const notification of due) {
        await this.deliver(notification);
      }
    } catch (error) {
      this.logFailure('Sending verification status messages failed', error);
    } finally {
      this.delivering = false;
    }
  }

  private async deliver(notification: VerificationNotification) {
    const { id, workflowRuntimeDataId, projectId } = notification;
    let isClaimed = false;

    try {
      const earlier = await this.prismaService.verificationNotification.findFirst({
        where: {
          workflowRuntimeDataId,
          state: NotificationState.PENDING,
          createdAt: { lt: notification.createdAt },
        },
        orderBy: { nextAttemptAt: 'desc' },
        select: { nextAttemptAt: true },
      });

      if (earlier) {
        // Looked at again once the earlier one is due, and out of the way of records that can be
        // sent now: an earlier one may wait a day for its next try.
        const nextLook = Math.max(
          Date.now() + WAIT_FOR_EARLIER_MS,
          earlier.nextAttemptAt.getTime(),
        );

        await this.prismaService.verificationNotification.updateMany({
          where: { id, state: NotificationState.PENDING, attempts: notification.attempts },
          data: { nextAttemptAt: new Date(nextLook) },
        });

        return;
      }

      // Taken only if nobody else took it since it was read.
      const { count } = await this.prismaService.verificationNotification.updateMany({
        where: {
          id,
          state: NotificationState.PENDING,
          attempts: notification.attempts,
          nextAttemptAt: notification.nextAttemptAt,
        },
        data: { nextAttemptAt: new Date(Date.now() + LEASE_MS) },
      });

      if (count !== 1) return;

      isClaimed = true;

      const [customer, verification] = await Promise.all([
        this.prismaService.customer.findFirst({
          where: { projects: { some: { id: projectId } } },
          select: { subscriptions: true, authenticationConfiguration: true },
        }),
        this.prismaService.workflowRuntimeData.findFirst({
          where: { id: workflowRuntimeDataId, projectId },
          select: { endUser: { select: { correlationId: true } } },
        }),
      ]);
      const address = getSubscribedAddress(customer?.subscriptions);

      if (address === undefined || !verification) {
        await this.prismaService.verificationNotification.update({
          where: { id },
          data: {
            state: NotificationState.SKIPPED,
            lastError: verification ? 'no-address' : 'no-verification',
          },
        });

        return;
      }

      try {
        const status = await this.send(
          notification,
          verification.endUser?.correlationId ?? null,
          address,
          customer?.authenticationConfiguration,
        );

        if (status < 200 || status > 299) throw new DeliveryError(`http-${status}`);
      } catch (error) {
        if (!(error instanceof DeliveryError)) throw error;

        await this.recordFailedTry(notification, error.code);

        return;
      }

      await this.prismaService.verificationNotification.update({
        where: { id },
        data: {
          state: NotificationState.DELIVERED,
          attempts: notification.attempts + 1,
          deliveredAt: new Date(),
          lastError: null,
        },
      });
    } catch (error) {
      this.logFailure('Sending a verification status message failed', error, { id });

      // Counted as a try, so that a record that keeps failing this way is given up in the end.
      // If even that cannot be written, it keeps its lease and is tried again when that runs out.
      if (isClaimed) {
        await this.recordFailedTry(notification, 'internal').catch(() => undefined);
      }
    }
  }

  private async send(
    notification: VerificationNotification,
    userId: string | null,
    address: unknown,
    authenticationConfiguration: unknown,
  ) {
    const allowLocal = isLocalDestinationAllowed();
    const url = toDestination(address, allowLocal);
    const secret = isRecord(authenticationConfiguration)
      ? authenticationConfiguration[SECRET_FIELD]
      : undefined;

    // Without a signature the receiver cannot tell the message from one anybody made up.
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
      throw new DeliveryError('no-secret');
    }

    const body = JSON.stringify(toPayload(notification, userId));

    return await postJson({
      url,
      body,
      headers: {
        'User-Agent': 'verification-notifications/1',
        [EVENT_ID_HEADER]: notification.id,
        [SIGNATURE_HEADER]: sign(secret, body, new Date()),
      },
      timeoutMs: REQUEST_TIMEOUT_MS,
      allowLocal,
    });
  }

  private async recordFailedTry({ id, attempts }: VerificationNotification, code: string) {
    const failedAttempts = attempts + 1;
    const delayMs = getRetryDelayMs(failedAttempts);
    const isGivenUp = delayMs === null;

    await this.prismaService.verificationNotification.update({
      where: { id },
      data: {
        attempts: failedAttempts,
        lastError: code,
        ...(isGivenUp
          ? { state: NotificationState.FAILED }
          : { nextAttemptAt: new Date(Date.now() + delayMs) }),
      },
    });

    if (isGivenUp) {
      this.logger.error('A verification status message was given up', {
        id,
        attempts: failedAttempts,
        reason: code,
      });

      return;
    }

    this.logger.warn('A verification status message was not delivered; it is tried again', {
      id,
      attempts: failedAttempts,
      reason: code,
    });
  }

  // Only what kind of error it was: a database error's message can hold a row's values.
  private logFailure(message: string, error: unknown, data: Record<string, unknown> = {}) {
    const { name, code } = (isRecord(error) ? error : {}) as { name?: unknown; code?: unknown };

    this.logger.error(message, {
      ...data,
      error: typeof name === 'string' ? name : 'unknown',
      ...(typeof code === 'string' && { code }),
    });
  }
}
