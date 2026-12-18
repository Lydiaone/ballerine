import {
  Injectable,
  NotFoundException,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { PrismaService } from '@/prisma/prisma.service';
import type { PrismaTransaction } from '@/types';

import {
  ActorType,
  AuditAction,
  IActor,
  VerificationAuditService,
} from '../audit/verification-audit.service';
import { KYC_LINK_WORKFLOW_NAME } from '../verification.consts';
import { deleteStoredFile, IStoredFile } from './stored-file';

/** Why a verification was deleted, as kept in the audit log. */
export const ErasureReason = {
  /** The product asked, for example because the person did. */
  REQUEST: 'request',
  /** It was never finished, or was decided longer ago than it is kept. */
  RETENTION: 'retention',
} as const;

type TErasureReason = (typeof ErasureReason)[keyof typeof ErasureReason];

// States in which a verification waits for the person, and in which it is decided.
const UNFINISHED_STATES = ['awaiting_capture', 'revision'];
const DECIDED_STATES = ['approved', 'rejected'];

const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
const SWEEP_BATCH = 20;
// Batches one sweep goes through at most; the rest waits for the next hour.
const MAX_SWEEP_BATCHES = 10;
// How often a deletion is started again when the person's documents changed while it ran.
const MAX_TRIES = 3;
// A verification nobody finished is deleted after this many days unless configured otherwise.
// A decided one is kept until the product deletes it, unless KYC_DELETE_DECIDED_AFTER_DAYS is
// set: how long it must be kept is a legal question for the product.
const DEFAULT_UNFINISHED_DAYS = 30;

const isVerification = { workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME } };

/**
 * A number of days from the environment: unset gives the default, 0 or "off" turns the rule
 * off. Anything else is a mistake, and turns the rule off rather than delete on a guess.
 */
export const readDays = (name: string, fallback: number | undefined) => {
  const value = process.env[name]?.trim();

  if (!value) return { days: fallback };

  if (value === '0' || value.toLowerCase() === 'off') return { days: undefined };

  const days = Number(value);

  return Number.isInteger(days) && days > 0 && days <= 36500
    ? { days }
    : { days: undefined, invalid: true };
};

class DocumentsChangedError extends Error {}

/**
 * Deletes verifications: the case, the person's photos (stored files included), their links,
 * status messages, documents and notes, and the person's record once no case of theirs is left.
 *
 * What stays is an entry in the audit log, with ids only. A copy in a database backup stays
 * until that backup expires.
 *
 * The product deletes a verification, or everything about one person, through its API. Besides
 * that, verifications nobody finished are deleted after KYC_DELETE_UNFINISHED_AFTER_DAYS (30 by
 * default), and decided ones after KYC_DELETE_DECIDED_AFTER_DAYS if that is set.
 */
@Injectable()
export class VerificationErasureService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  private sweeping = false;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: VerificationAuditService,
    private readonly logger: AppLoggerService,
  ) {}

  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test') return;

    for (const name of ['KYC_DELETE_UNFINISHED_AFTER_DAYS', 'KYC_DELETE_DECIDED_AFTER_DAYS']) {
      if (readDays(name, undefined).invalid) {
        this.logger.error(`${name} is not a number of days; that rule is off`);
      }
    }

    this.timer = setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  /** Deletes one verification of the product's. */
  async eraseVerification(id: string, projectId: string, actor: IActor) {
    const verification = await this.prismaService.workflowRuntimeData.findFirst({
      where: { id, projectId, ...isVerification },
      select: { id: true, endUserId: true },
    });

    if (!verification) throw new NotFoundException('Verification not found');

    await this.erase(
      [verification.id],
      verification.endUserId,
      projectId,
      actor,
      ErasureReason.REQUEST,
    );
  }

  /** Deletes every verification of one of the product's users, and what is kept about them. */
  async eraseUser(userId: string, projectId: string, actor: IActor) {
    const endUser = await this.prismaService.endUser.findFirst({
      where: { correlationId: userId, projectId },
      select: { id: true },
    });

    if (!endUser) throw new NotFoundException('No verification of this user');

    const cases = await this.prismaService.workflowRuntimeData.findMany({
      where: { endUserId: endUser.id, projectId, ...isVerification },
      select: { id: true },
    });

    // A person this service never verified (one of another workflow's, under the same id) is
    // not deleted through here. Nor is one whose verifications are all deleted: their record
    // went with the last of them.
    if (!cases.length) throw new NotFoundException('No verification of this user');

    await this.erase(
      cases.map(({ id }) => id),
      endUser.id,
      projectId,
      actor,
      ErasureReason.REQUEST,
    );

    return { deleted: cases.length };
  }

  /** Deletes the verifications that are kept no longer. Never throws. */
  async sweep(now = new Date()) {
    if (this.sweeping) return;

    this.sweeping = true;

    try {
      const unfinished = readDays('KYC_DELETE_UNFINISHED_AFTER_DAYS', DEFAULT_UNFINISHED_DAYS).days;
      const decided = readDays('KYC_DELETE_DECIDED_AFTER_DAYS', undefined).days;
      const before = (days: number) => new Date(now.getTime() - days * DAY_MS);
      const rules = [
        ...(unfinished
          ? [
              {
                state: { in: UNFINISHED_STATES },
                updatedAt: { lt: before(unfinished) },
                // A link the product asked for recently keeps it, too.
                WorkflowRuntimeDataToken: { none: { createdAt: { gte: before(unfinished) } } },
              },
            ]
          : []),
        ...(decided ? [{ state: { in: DECIDED_STATES }, updatedAt: { lt: before(decided) } }] : []),
      ];

      if (!rules.length) return;

      // One that cannot be deleted now is passed over for the rest of this sweep, so that it
      // does not hold up the others; the next sweep tries it again.
      const failed: string[] = [];

      for (let batch = 0; batch < MAX_SWEEP_BATCHES; batch++) {
        const due = await this.prismaService.workflowRuntimeData.findMany({
          where: { ...isVerification, OR: rules, ...(failed.length && { id: { notIn: failed } }) },
          orderBy: { updatedAt: 'asc' },
          take: SWEEP_BATCH,
          select: { id: true, projectId: true, endUserId: true },
        });

        for (const { id, projectId, endUserId } of due) {
          await this.erase(
            [id],
            endUserId,
            projectId,
            { type: ActorType.SYSTEM },
            ErasureReason.RETENTION,
          ).catch(error => {
            failed.push(id);
            this.logger.error('A verification due for deletion could not be deleted', {
              id,
              error: error instanceof Error ? error.name : 'unknown',
            });
          });
        }

        if (due.length < SWEEP_BATCH) break;
      }
    } catch (error) {
      this.logger.error('Looking for verifications due for deletion failed', {
        error: error instanceof Error ? error.name : 'unknown',
      });
    } finally {
      this.sweeping = false;
    }
  }

  private async erase(
    caseIds: string[],
    endUserId: string | null,
    projectId: string,
    actor: IActor,
    reason: TErasureReason,
  ) {
    // The person's links stop working first, so that nothing is added while this runs.
    await this.prismaService.workflowRuntimeDataToken.updateMany({
      where: { workflowRuntimeDataId: { in: caseIds }, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    for (let tries = 1; ; tries++) {
      try {
        await this.tryErase(caseIds, endUserId, projectId, actor, reason);

        return;
      } catch (error) {
        // An upload that was under way when the links stopped working landed meanwhile.
        if (!(error instanceof DocumentsChangedError) || tries >= MAX_TRIES) throw error;
      }
    }
  }

  private async tryErase(
    caseIds: string[],
    endUserId: string | null,
    projectId: string,
    actor: IActor,
    reason: TErasureReason,
  ) {
    const prisma = this.prismaService;
    // The person's record goes with their last case; with another case left, it stays for that.
    const isPersonErased =
      endUserId !== null &&
      (await prisma.workflowRuntimeData.count({
        where: { endUserId, id: { notIn: caseIds } },
      })) === 0;
    const ofPerson = <T>(where: T) => (isPersonErased ? [where] : []);

    // The files are found through the case's documents, never through the file ids written in
    // the case: those come partly from the person's page, and could name someone else's photo.
    const [documents, notes] = await Promise.all([
      prisma.document.findMany({
        where: {
          projectId,
          OR: [{ workflowRuntimeDataId: { in: caseIds } }, ...ofPerson({ endUserId })],
        },
        select: { id: true, files: { select: { fileId: true } } },
      }),
      prisma.note.findMany({
        where: {
          projectId,
          OR: [{ noteableId: { in: caseIds } }, ...ofPerson({ entityId: endUserId as string })],
        },
        select: { id: true, fileIds: true },
      }),
    ]);
    const documentIds = documents.map(({ id }) => id);
    const owners = [...documentIds, ...(isPersonErased ? [endUserId as string] : [])];
    // A note names its attachments itself, and a reviewer writes the note: it could name
    // anyone's file. Only an attachment of its own goes with it, one that is no part of a
    // document outside these (an attachment is stored without an owner).
    const noteFileIds = notes.flatMap(({ fileIds: ids }) => ids);
    // A file is stored under the id of the document it belongs to; replaced ones stay there, and
    // older uploads left a copy under the person's id.
    const files: IStoredFile[] = await prisma.file.findMany({
      where: {
        projectId,
        OR: [
          { id: { in: documents.flatMap(({ files }) => files.map(({ fileId }) => fileId)) } },
          { userId: { in: owners } },
          {
            id: { in: noteFileIds },
            userId: { in: ['', ...owners] },
            documentFiles: { every: { documentId: { in: documentIds } } },
          },
        ],
      },
      select: { id: true, fileNameOnDisk: true, fileNameInBucket: true },
    });

    // The stored photos go before the records that point to them: should one fail, the records
    // are still there to try again with, and no photo is left that nothing points to.
    for (const file of files) {
      try {
        await deleteStoredFile(file);
      } catch (error) {
        this.logger.error('A stored photo could not be deleted', {
          fileId: file.id,
          error: error instanceof Error ? error.name : 'unknown',
        });

        throw new ServiceUnavailableException(
          'The photos could not all be deleted, and nothing else was. Try again later.',
        );
      }
    }

    await prisma.$transaction(
      async transaction => {
        // An upload adds its document while holding a lock on its case (the reference to it),
        // so this waits for one under way, which then shows below. One that starts later finds
        // the case gone.
        if (caseIds.length) {
          await transaction.$queryRaw`SELECT id FROM "WorkflowRuntimeData" WHERE id = ANY(${caseIds}) FOR UPDATE`;
        }

        await this.assertSameDocuments(transaction, caseIds, documentIds);
        // A replaced photo adds no document, only a file: that is compared too.
        await this.assertSameFiles(transaction, projectId, documentIds, owners, files);

        await this.deleteRecords(transaction, {
          caseIds,
          documentIds,
          noteIds: notes.map(({ id }) => id),
          fileIds: files.map(({ id }) => id),
          projectId,
          endUserId: isPersonErased ? endUserId : null,
        });

        await this.auditService.record(
          caseIds.map(verificationId => ({
            projectId,
            verificationId,
            action: AuditAction.DELETED,
            actor,
            detail: { reason, photos: files.length, person: isPersonErased },
          })),
          transaction,
        );
      },
      { timeout: 60 * 1000 },
    );
  }

  private async assertSameFiles(
    transaction: PrismaTransaction,
    projectId: string,
    documentIds: string[],
    owners: string[],
    files: IStoredFile[],
  ) {
    const known = new Set(files.map(({ id }) => id));
    const now = await transaction.file.findMany({
      where: {
        projectId,
        OR: [
          { userId: { in: owners } },
          { documentFiles: { some: { documentId: { in: documentIds } } } },
        ],
      },
      select: { id: true },
    });

    if (now.some(({ id }) => !known.has(id))) throw new DocumentsChangedError();
  }

  private async assertSameDocuments(
    transaction: PrismaTransaction,
    caseIds: string[],
    documentIds: string[],
  ) {
    const now = await transaction.document.findMany({
      where: { workflowRuntimeDataId: { in: caseIds } },
      select: { id: true },
    });

    if (now.some(({ id }) => !documentIds.includes(id))) throw new DocumentsChangedError();
  }

  private async deleteRecords(
    transaction: PrismaTransaction,
    {
      caseIds,
      documentIds,
      noteIds,
      fileIds,
      projectId,
      endUserId,
    }: {
      caseIds: string[];
      documentIds: string[];
      noteIds: string[];
      fileIds: string[];
      projectId: string;
      endUserId: string | null;
    },
  ) {
    const byCase = { workflowRuntimeDataId: { in: caseIds } };

    await transaction.verificationNotification.deleteMany({ where: byCase });
    await transaction.workflowLog.deleteMany({ where: byCase });
    await transaction.workflowRuntimeDataToken.deleteMany({
      where: { OR: [byCase, ...(endUserId ? [{ endUserId }] : [])] },
    });
    // An alert is about transactions, not the person; it stays without the case.
    await transaction.alert.updateMany({ where: byCase, data: { workflowRuntimeDataId: null } });
    await transaction.note.deleteMany({ where: { id: { in: noteIds }, projectId } });
    await transaction.document.deleteMany({ where: { id: { in: documentIds }, projectId } });
    await transaction.file.deleteMany({ where: { id: { in: fileIds }, projectId } });
    await transaction.workflowRuntimeData.deleteMany({ where: { id: { in: caseIds }, projectId } });

    if (!endUserId) return;

    await transaction.endUsersOnBusinesses.deleteMany({ where: { endUserId } });
    await transaction.counterparty.updateMany({ where: { endUserId }, data: { endUserId: null } });
    await transaction.endUser.deleteMany({ where: { id: endUserId, projectId } });
  }
}
