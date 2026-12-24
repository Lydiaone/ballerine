import { createHash } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';

import { ARRAY_MERGE_OPTION, BUILT_IN_EVENT } from '@ballerine/workflow-core';
import { Injectable, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { WorkflowRuntimeDataStatus } from '@prisma/client';
import { ClsService } from 'nestjs-cls';

import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import { defaultPrismaTransactionOptions } from '@/prisma/prisma.util';
import { StorageService } from '@/storage/storage.service';
import type { TProjectId } from '@/types';
import { WorkflowRuntimeDataRepository } from '@/workflow/workflow-runtime-data.repository';
import { WorkflowService } from '@/workflow/workflow.service';

import {
  ActorType,
  AuditAction,
  VerificationAuditService,
} from '../audit/verification-audit.service';
import {
  AUTOMATIC_CHECKS_STATE,
  CHECKS_DONE_EVENT,
  KYC_LINK_WORKFLOW_NAME,
} from '../verification.consts';
import {
  decide,
  getDecisionSettings,
  getEarlierOutcome,
  getEarlierRetakeReasons,
  getRetakesSoFar,
  Outcome,
  toDocumentDecision,
} from './automatic-decision';
import {
  CheckFlag,
  describeFlags,
  getEarlierChecks,
  getPhotosToCheck,
  hasFinalDecision,
  type ICheckedPhotos,
  type IDocumentPhotos,
  isSamePhotos,
  readIdentity,
  type TCheckFlag,
  type TDocumentCheck,
  toDocumentCheck,
  toDocumentProperties,
  toFaceSummary,
  toReadingSummary,
  type TPhotosToCheck,
  getIdentityChecks,
  IDENTITY_CHECKS_OUTPUT,
} from './check-results';
import { compareNames, NameMatch, type TNameMatch } from './name-match';
import {
  type ICheckImage,
  VerificationServiceClient,
  VerificationServiceError,
} from './verification-service.client';

/** Where the outcome of the checks is kept in a case: context.pluginsOutput.identityChecks. */
// Reading and comparing is slow and takes memory. Past this number of documents, which no
// honest verification reaches, the rest go to the reviewer unchecked.
const MAX_DOCUMENTS = 3;
// How often cases that still wait for their checks are looked for and tried again.
const SWEEP_INTERVAL_MS = 2 * 60 * 1000;
// A case handed in more recently than this is still being handled by the instance that took the
// hand-in. Longer than the slowest run: every call for MAX_DOCUMENTS documents timing out.
const SWEEP_MIN_AGE_MS = 10 * 60 * 1000;
const SWEEP_BATCH = 20;
// The longest a run may take before the cases behind it are no longer kept waiting. Longer than
// the slowest honest run, and shorter than SWEEP_MIN_AGE_MS, so the sweep that tries the case
// again finds the queue free.
const MAX_RUN_MS = 8 * 60 * 1000;
// After this many tries a case goes to a reviewer without checks, so that it never waits on a
// service that stays down. Counted per process: a restart starts over.
const MAX_ATTEMPTS = 5;

interface IStoredPhoto extends ICheckImage {
  fileId: string;
  /** Of the content: the same photo uploaded twice has two file ids and one hash. */
  hash: string;
}

interface ICheckedDocument {
  documentId: string;
  /** What was read, to be shown on the document. Empty when the document was not read. */
  properties: Partial<Record<string, string | boolean>>;
  check: TDocumentCheck;
  /** The document was read in this run, not only compared with a new selfie. */
  wasRead?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// An error's message can quote what was being stored, such as a name read from a document.
// Only its kind goes to the log.
const describeError = (error: unknown) => {
  if (error instanceof VerificationServiceError) return error.message;

  if (!(error instanceof Error)) return 'unknown error';

  const { code } = error as { code?: unknown };

  return typeof code === 'string' ? `${error.name} ${code}` : error.name;
};

/** The name the product gave for the person when it created the verification, if it gave one. */
const getGivenName = (context: Record<string, unknown>) => {
  const entity = isRecord(context.entity) ? context.entity : {};

  return isRecord(entity.data) ? entity.data : {};
};

const NAME_PRINTED_CHECK = 'name-printed-on-document';

/**
 * Adds the finding that the document's name is not, or may not be, the one the product gave.
 * Only a name read in this run, from a machine-readable zone whose check digits hold, is
 * compared: anything else may be misread, or printed by anyone.
 *
 * Check digits do not cover the name, so a name with nothing in common counts as another
 * person's only when the document also prints the name its zone holds. Where that could not be
 * told, the zone's name may be misread, and the finding is the weaker one.
 */
const withNameCheck = (
  document: ICheckedDocument,
  givenName: Record<string, unknown>,
): ICheckedDocument => {
  const { check, properties, wasRead } = document;
  const isReliable = check.reading?.source === 'mrz' && check.reading.mrzValid === true;

  if (!wasRead || !isReliable) return document;

  const isNamePrinted = check.reading?.checks.some(
    ({ name, result }) => name === NAME_PRINTED_CHECK && result === 'pass',
  );
  const flags: Partial<Record<TNameMatch, TCheckFlag>> = {
    [NameMatch.MISMATCH]: isNamePrinted ? CheckFlag.NAME_DIFFERS : CheckFlag.NAME_MAY_DIFFER,
    [NameMatch.UNCERTAIN]: CheckFlag.NAME_MAY_DIFFER,
  };
  const flag = flags[compareNames(givenName, properties)];

  return flag ? { ...document, check: { ...check, flags: [...check.flags, flag] } } : document;
};

const getPhotos = (context: unknown) =>
  getPhotosToCheck(isRecord(context) ? context.documents : undefined, getIdentityChecks(context));

/**
 * Runs the automatic checks of a verification after the person handed it in: every identity
 * document is read and its portrait compared with the selfie (services/verification-service).
 * What was read goes into the document's fields, the outcome of the checks under
 * context.pluginsOutput.identityChecks, and the case moves on.
 *
 * Where it moves to is decided from what the checks found (see automatic-decision.ts): the
 * case is rejected, sent back to the person for new photos, approved if that is switched on,
 * or left to a reviewer. The checks run in this process, one case at
 * a time, outside the request that handed the case in. A case whose checks were interrupted,
 * or whose service did not answer, is picked up again by a regular sweep, in any instance of
 * the backend.
 */
@Injectable()
export class VerificationChecksService implements OnApplicationBootstrap, OnApplicationShutdown {
  /** Failed tries, by case. */
  private readonly attempts = new Map<string, number>();
  private queue: Promise<void> = Promise.resolve();
  private sweepTimer?: NodeJS.Timeout;
  private sweeping = false;
  private maxRunMs = MAX_RUN_MS;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly workflowService: WorkflowService,
    private readonly workflowRuntimeDataRepository: WorkflowRuntimeDataRepository,
    private readonly storageService: StorageService,
    private readonly client: VerificationServiceClient,
    private readonly logger: AppLoggerService,
    private readonly cls: ClsService,
    private readonly auditService: VerificationAuditService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;

    const { enabled, approval } = getDecisionSettings();

    this.logger.log(
      enabled
        ? `Verifications are decided without a reviewer where the checks allow; approval is ${
            approval ? 'on' : 'off'
          } (KYC_AUTOMATIC_DECISIONS, KYC_AUTOMATIC_APPROVAL)`
        : 'Every verification goes to a reviewer (KYC_AUTOMATIC_DECISIONS is off)',
    );

    if (!this.client.isConfigured()) {
      this.logger.warn(
        'The verification service is not configured (VERIFICATION_SERVICE_URL, ' +
          'VERIFICATION_SERVICE_TOKEN): verifications go to review without automatic checks',
      );
    }

    this.sweepTimer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    // The timer alone does not keep a process alive, for example a script that loads the app.
    this.sweepTimer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.sweepTimer);
  }

  /** Starts the checks of a case without waiting for them. Never throws. */
  start(caseId: string, projectId: TProjectId) {
    void this.enqueue(caseId, projectId);
  }

  /** Runs the checks of every case that waits for them and is not being handled. */
  async sweep() {
    if (this.sweeping) return;

    this.sweeping = true;

    try {
      const waiting = await this.prismaService.workflowRuntimeData.findMany({
        where: {
          state: AUTOMATIC_CHECKS_STATE,
          status: WorkflowRuntimeDataStatus.active,
          workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME },
          updatedAt: { lt: new Date(Date.now() - SWEEP_MIN_AGE_MS) },
        },
        select: { id: true, projectId: true },
        orderBy: { updatedAt: 'asc' },
        take: SWEEP_BATCH,
      });

      for (const { id, projectId } of waiting) {
        await this.enqueue(id, projectId);
      }
    } catch (error) {
      this.logger.error('Could not look for cases that wait for their automatic checks', {
        reason: describeError(error),
      });
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * Runs the checks of one case after those already waiting: one case at a time keeps the
   * memory for photos and the load on the service small.
   *
   * The run gets a request context of its own. Started from the hand-in request, it would
   * otherwise inherit that request's, and the case's history would name the person as the one
   * who stored the results and moved their own case on to review.
   */
  private enqueue(caseId: string, projectId: TProjectId) {
    const run = this.queue.then(() => {
      let timer: NodeJS.Timeout | undefined;
      // A run that never ends, on a download or a request that hangs, must not hold up every
      // case after it. Past the limit the queue moves on; the sweep tries the case again.
      const limit = new Promise<void>(resolve => {
        timer = setTimeout(() => {
          this.logger.error('The automatic checks of a case took too long and were left', {
            caseId,
          });
          resolve();
        }, this.maxRunMs);
        timer.unref();
      });

      return Promise.race([
        this.cls.run({ ifNested: 'override' }, () => this.run(caseId, projectId)),
        limit,
      ]).finally(() => clearTimeout(timer));
    });

    this.queue = run.catch(() => undefined);

    return this.queue;
  }

  /** Runs the checks of one case and moves it on. Does nothing for a case that is elsewhere. */
  async run(caseId: string, projectId: TProjectId) {
    try {
      const verification = await this.prismaService.workflowRuntimeData.findFirst({
        where: {
          id: caseId,
          projectId,
          state: AUTOMATIC_CHECKS_STATE,
          status: WorkflowRuntimeDataStatus.active,
          workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME },
        },
        select: { context: true },
      });

      if (!verification) {
        this.attempts.delete(caseId);

        return;
      }

      const attempt = (this.attempts.get(caseId) ?? 0) + 1;

      this.attempts.set(caseId, attempt);

      const photos = getPhotos(verification.context);
      const checked = await this.check(caseId, attempt, photos, projectId);

      if (!checked) return;

      await this.store(caseId, projectId, photos, checked);
      this.attempts.delete(caseId);
    } catch (error) {
      // A case that could not be stored stays in its checks and is tried again by the sweep.
      this.logger.error('The automatic checks of a case failed', {
        caseId,
        reason: describeError(error),
      });
    }
  }

  /**
   * The result for each document, or nothing when the case is to be tried again later. After
   * MAX_ATTEMPTS failed tries, whatever failed, the service is not asked again and the case
   * goes on with the note that its checks did not run.
   */
  private async check(
    caseId: string,
    attempt: number,
    photos: TPhotosToCheck,
    projectId: TProjectId,
  ) {
    const notRun = () =>
      photos.documents.map(document =>
        this.withoutChecks(document, photos.selfie, CheckFlag.CHECKS_NOT_RUN),
      );

    if (!this.client.isConfigured() || attempt > MAX_ATTEMPTS) return notRun();

    try {
      return await this.checkDocuments(photos, projectId);
    } catch (error) {
      const reason = describeError(error);

      if (attempt < MAX_ATTEMPTS) {
        this.logger.log('Automatic checks postponed', { caseId, attempt, reason });

        return undefined;
      }

      this.logger.error('Automatic checks given up; the case goes to review unchecked', {
        caseId,
        reason,
      });

      return notRun();
    }
  }

  private withoutChecks(
    {
      documentId,
      front,
      back,
      earlierReading,
      earlierFlags = [],
      earlierHashes,
      earlierReadValues,
    }: IDocumentPhotos,
    selfie: string | undefined,
    flag: TCheckFlag,
    problem?: string,
  ): ICheckedDocument {
    return {
      documentId,
      properties: {},
      check: toDocumentCheck({
        photos: { front, back, selfie },
        // Kept, so that the next hand-in is still compared with them.
        earlierHashes,
        reading: earlierReading,
        // Nothing is read here: what the document holds was read earlier, or never.
        readValues: earlierReadValues,
        flags: [flag, ...earlierFlags],
        problem,
      }),
    };
  }

  /**
   * Checks each document. Throws when the service cannot be used right now, so the whole case
   * is tried again later; photos the service refuses are flagged instead.
   */
  private async checkDocuments({ selfie, documents }: TPhotosToCheck, projectId: TProjectId) {
    const selfiePhoto = selfie ? await this.readPhoto(selfie, projectId) : undefined;
    const checked: ICheckedDocument[] = [];

    for (const document of documents.slice(0, MAX_DOCUMENTS)) {
      checked.push(await this.checkDocument(document, selfiePhoto, projectId));
    }

    return [
      ...checked,
      ...documents
        .slice(MAX_DOCUMENTS)
        .map(document => this.withoutChecks(document, selfie, CheckFlag.CHECKS_NOT_RUN)),
    ];
  }

  private async checkDocument(
    document: IDocumentPhotos,
    selfie: IStoredPhoto | undefined,
    projectId: TProjectId,
  ): Promise<ICheckedDocument> {
    const {
      documentId,
      scope,
      front,
      back,
      earlierReading,
      earlierFlags = [],
      earlierHashes = [],
      earlierFileIds = [],
      earlierReadValues,
    } = document;
    const photos: ICheckedPhotos = { front, back, selfie: selfie?.fileId };

    // The front carries the portrait and, on most documents, what is read.
    if (!front) return this.withoutChecks(document, selfie?.fileId, CheckFlag.PHOTO_MISSING);

    const frontPhoto = await this.readPhoto(front, projectId);
    const backPhoto = back ? await this.readPhoto(back, projectId) : undefined;

    try {
      const read =
        scope === 'all' ? await this.client.readDocument(frontPhoto, backPhoto) : undefined;
      // Compared with itself a photo always matches, which says nothing about the person.
      const isSelfieTheDocument =
        Boolean(selfie) && [frontPhoto, backPhoto].some(photo => photo?.hash === selfie?.hash);
      const face =
        selfie && !isSelfieTheDocument
          ? toFaceSummary(await this.client.matchFaces(selfie, frontPhoto))
          : undefined;
      const hashes = {
        front: frontPhoto.hash,
        ...(backPhoto && { back: backPhoto.hash }),
        ...(selfie && { selfie: selfie.hash }),
      };
      // The person was asked for new photos and sent a file of an earlier hand-in again. A photo
      // that kept its file is not one that was sent again.
      const isHandedInBefore = [frontPhoto, backPhoto, selfie].some(
        photo =>
          photo && !earlierFileIds.includes(photo.fileId) && earlierHashes.includes(photo.hash),
      );

      return {
        documentId,
        wasRead: Boolean(read),
        properties: toDocumentProperties(read && readIdentity(read).values, face),
        check: toDocumentCheck({
          photos,
          hashes,
          earlierHashes,
          reading: read ? toReadingSummary(read) : earlierReading,
          readValues: read ? readIdentity(read).values : earlierReadValues,
          face,
          flags: [
            ...earlierFlags,
            ...(selfie ? [] : [CheckFlag.PHOTO_MISSING]),
            ...(isSelfieTheDocument ? [CheckFlag.SELFIE_IS_DOCUMENT_PHOTO] : []),
            ...(isHandedInBefore ? [CheckFlag.PHOTO_HANDED_IN_BEFORE] : []),
          ],
        }),
      };
    } catch (error) {
      if (error instanceof VerificationServiceError && error.kind === 'refused') {
        return this.withoutChecks(
          document,
          selfie?.fileId,
          CheckFlag.PHOTO_NOT_USABLE,
          error.message,
        );
      }

      throw error;
    }
  }

  private toPhoto(fileId: string, content: Buffer, mimeType: string): IStoredPhoto {
    return { fileId, content, mimeType, hash: createHash('sha256').update(content).digest('hex') };
  }

  private async readPhoto(fileId: string, projectId: TProjectId): Promise<IStoredPhoto> {
    const fetched = await this.storageService.fetchFileContent({
      id: fileId,
      projectIds: [projectId],
    });

    if (fetched.content) return this.toPhoto(fileId, fetched.content, fetched.mimeType);

    if (!('filePath' in fetched) || !fetched.filePath) {
      throw new Error('A photo of the case could not be read from storage.');
    }

    try {
      return this.toPhoto(fileId, await readFile(fetched.filePath), fetched.mimeType);
    } finally {
      // A photo kept in a bucket (or at a remote address) is downloaded to a temporary file to
      // be read. It is removed again: a person's ID photo must not stay behind on the server's
      // disk. A photo kept on this disk is the original and stays.
      if ('isTemporaryCopy' in fetched && fetched.isTemporaryCopy) {
        await unlink(fetched.filePath).catch(() => undefined);
      }
    }
  }

  /**
   * Writes the result into the case, decides it where the findings allow, and moves it on.
   *
   * A decision is stored on the documents in the form a reviewer's has. The case then leaves
   * review at once, by the same rules and with the same message to the product as after a
   * reviewer decided. Nothing is decided for a case in which a reviewer already approved or
   * rejected a document.
   *
   * The photos were read before the case was locked here, so the case may have changed since:
   * finished by another instance, or holding other photos. Then nothing is written; if the case
   * still waits for its checks, the next sweep runs them on what it holds now.
   */
  private async store(
    caseId: string,
    projectId: TProjectId,
    photos: TPhotosToCheck,
    checkedDocuments: ICheckedDocument[],
  ) {
    await this.prismaService.$transaction(async transaction => {
      const lockedCase = await this.workflowRuntimeDataRepository.findByIdAndLock(
        caseId,
        {},
        [projectId],
        transaction,
      );

      if (
        lockedCase.state !== AUTOMATIC_CHECKS_STATE ||
        lockedCase.status !== WorkflowRuntimeDataStatus.active ||
        !isSamePhotos(photos, getPhotos(lockedCase.context))
      ) {
        return;
      }

      const context = isRecord(lockedCase.context) ? lockedCase.context : {};
      const givenName = getGivenName(context);
      const checked = checkedDocuments.map(document => withNameCheck(document, givenName));
      const byDocument = new Map(checked.map(document => [document.documentId, document]));
      const caseDocuments = (Array.isArray(context.documents) ? context.documents : []).filter(
        isRecord,
      );
      // Results of documents that are still in the case and were not checked this time.
      const kept = [...getEarlierChecks(getIdentityChecks(context)).values()].filter(
        ({ documentId }) =>
          !byDocument.has(documentId) && caseDocuments.some(({ id }) => id === documentId),
      );
      const retakesSoFar = getRetakesSoFar(getIdentityChecks(context));
      // A case a reviewer has had is theirs: they asked for the new photos, and they see what
      // the checks say about them. That is a case with a document they approved or rejected,
      // and a case that was checked before and comes back from anything but this service's own
      // request for new photos. A reviewer who sends every document back leaves no decision
      // on them, so the documents alone do not say it.
      const earlierChecks = getIdentityChecks(context);
      const isWithReviewer =
        caseDocuments.some(hasFinalDecision) ||
        (isRecord(earlierChecks) &&
          typeof earlierChecks.checkedAt === 'string' &&
          getEarlierOutcome(earlierChecks) !== Outcome.RETAKE);
      const decision = decide(
        isWithReviewer ? [] : checked.map(({ check }) => check),
        retakesSoFar,
        getDecisionSettings(),
        getEarlierRetakeReasons(earlierChecks),
      );
      const documentDecision = toDocumentDecision(decision);
      const withDecision = (document: Record<string, unknown>) =>
        documentDecision ? { ...document, decision: documentDecision } : document;
      const documents = caseDocuments.map(withDecision).map(document => {
        const result = byDocument.get(document.id as string);

        if (!result) return document;

        // What an earlier comparison said about the face does not outlive that comparison.
        const { isFaceMatching: _earlier, ...properties } = isRecord(document.properties)
          ? document.properties
          : ({} as Record<string, unknown>);

        return {
          ...document,
          properties: {
            ...properties,
            ...result.properties,
            automaticChecks: describeFlags(result.check.flags),
          },
        };
      });
      const checkedAt = new Date().toISOString();
      // A name from a machine-readable zone whose check digits hold, not one from a barcode
      // or a zone anyone can print.
      const named = checked.find(
        ({ check, properties }) =>
          check.reading?.source === 'mrz' &&
          check.reading.mrzValid &&
          (properties.firstName || properties.lastName),
      );

      // A person the product gave no name for would be listed without one in the back office.
      // The name read from their document stands in until the product supplies one.
      if (named && lockedCase.endUserId) {
        await transaction.endUser.updateMany({
          where: { id: lockedCase.endUserId, projectId, firstName: '', lastName: '' },
          data: {
            firstName: String(named.properties.firstName ?? ''),
            lastName: String(named.properties.lastName ?? ''),
          },
        });
      }

      await this.workflowService.event(
        {
          id: caseId,
          name: BUILT_IN_EVENT.DEEP_MERGE_CONTEXT,
          payload: {
            newContext: {
              documents,
              pluginsOutput: {
                [IDENTITY_CHECKS_OUTPUT]: {
                  checkedAt,
                  automaticDecision: {
                    outcome: decision.outcome,
                    reasons: decision.reasons,
                    decidedAt: checkedAt,
                    retakes: retakesSoFar + (decision.outcome === Outcome.RETAKE ? 1 : 0),
                  },
                  documents: [
                    ...kept,
                    ...checked.map(({ documentId, check }) => ({
                      documentId,
                      checkedAt,
                      ...check,
                    })),
                  ],
                },
              },
            },
            // Lists are stored as worked out here, not merged entry by entry with the old ones.
            arrayMergeOption: ARRAY_MERGE_OPTION.REPLACE,
          },
        },
        [projectId],
        projectId,
        transaction,
      );
      // Recorded with the decision itself: a case is not settled without a trace of why.
      await this.auditService.record(
        [
          {
            projectId,
            verificationId: caseId,
            action: AuditAction.DECIDED,
            actor: { type: ActorType.SYSTEM },
            detail: { outcome: decision.outcome, reasons: decision.reasons.join(',') },
          },
        ],
        transaction,
      );
      await this.workflowService.event(
        { id: caseId, name: CHECKS_DONE_EVENT },
        [projectId],
        projectId,
        transaction,
      );
    }, defaultPrismaTransactionOptions);
  }
}
