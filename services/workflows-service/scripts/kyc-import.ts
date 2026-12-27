/**
 * Takes over verifications that another provider decided before this service was in use: each
 * becomes a finished case, approved or rejected as that provider decided, with its photos
 * stored like any other photo here. Run it on the server, in the backend's container, with the
 * verifications on its input, one JSON object per line (see
 * src/collection-flow/verification/import/imported-verification.ts for the fields):
 *
 *   node dist/scripts/kyc-import.js --dry-run < bundle.ndjson   checks every line, writes nothing
 *   node dist/scripts/kyc-import.js < bundle.ndjson
 *
 * The input can come from another machine, so that it is never a file on the server:
 *
 *   ssh server docker exec -i kyc-backend-1 node dist/scripts/kyc-import.js < bundle.ndjson > report.csv
 *
 * What an imported verification is:
 *  - a case of the verification workflow in its final state, dated when the provider decided;
 *  - found by the product like any other: by its id, which the report gives next to the
 *    product's own id of the person. Its details name the provider in `importedFrom`;
 *  - not checked here: no document reading, no face comparison, no automatic decision;
 *  - not announced: the product gets no status message for it;
 *  - deleted like any other, photos and the provider's own records (`attachments`) included.
 *
 * A verification that was imported before (same provider and reference) is passed over, so a
 * run that stopped half way is simply run again. One that was imported and deleted since, at the
 * person's request or by a retention rule, is not brought back unless --also-deleted says so.
 * Do not restart or deploy the backend while it runs: a line cut off between storing a photo
 * and its record leaves that photo in the bucket, encrypted, with nothing pointing to it.
 *
 * The report, on the output, is CSV with one
 * line per input line; everything else is written to the error output and holds no personal
 * data. The exit code is 1 when a line was not imported.
 */
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { buildCollectionFlowState } from '@ballerine/common';
import {
  DocumentFileType,
  DocumentFileVariant,
  DocumentStatus,
  Prisma,
  PrismaClient,
  WorkflowRuntimeDataStatus,
} from '@prisma/client';
import {
  ActorType,
  AuditAction,
} from '../src/collection-flow/verification/audit/verification-audit.service';
import {
  IImportedFile,
  IImportedVerification,
  IMPORTED_FROM_FIELD,
  ImportError,
  toImportedDocument,
  toImportedFrom,
  toImportedVerification,
  TPhotoSide,
} from '../src/collection-flow/verification/import/imported-verification';
import {
  KYC_LINK_WORKFLOW_ID,
  KYC_LINK_WORKFLOW_NAME,
} from '../src/collection-flow/verification/verification.consts';
import { readDays } from '../src/collection-flow/verification/erasure/verification-erasure.service';
import { isFileEncryptionOn } from '../src/providers/file/file-encryption';
import { AwsS3FileConfig } from '../src/providers/file/file-provider/aws-s3-file.config';
import {
  deleteFromBucket,
  getBucketClient,
  putInBucket,
} from '../src/providers/file/file-provider/bucket';

const USAGE = `Usage:
  kyc-import [--dry-run] [--also-deleted] < bundle.ndjson`;

class UsageError extends Error {}

const Result = {
  IMPORTED: 'imported',
  ALREADY_IMPORTED: 'already-imported',
  /** Imported by an earlier run and deleted since. */
  DELETED_SINCE: 'deleted-since',
  WOULD_IMPORT: 'would-import',
  INVALID: 'invalid',
  FAILED: 'failed',
} as const;

type TResult = (typeof Result)[keyof typeof Result];

interface IReportLine {
  line: number;
  userId?: string;
  reference?: string;
  result: TResult;
  verificationId?: string;
  status?: string;
}

type TTransaction = Prisma.TransactionClient;

const say = (message: string) => process.stderr.write(`${message}\n`);

// The output is the report and nothing else: whatever a library prints goes to the error output.
console.log = console.error;
console.info = console.error;

/** The product verifications belong to, and the workflow its new cases are made of. */
const findSetup = async (client: PrismaClient) => {
  const first = await client.workflowDefinition.findUnique({
    where: { id: KYC_LINK_WORKFLOW_ID },
    select: { projectId: true },
  });

  if (!first?.projectId) throw new UsageError('Nothing is set up yet: run kyc-setup init first');

  const [project, definition] = await Promise.all([
    client.project.findUnique({
      where: { id: first.projectId },
      include: { customer: true },
    }),
    // The version a new verification of the product's gets (see VerificationService.create).
    client.workflowDefinition.findFirst({
      where: { name: KYC_LINK_WORKFLOW_NAME, projectId: first.projectId },
      orderBy: { version: 'desc' },
      select: { id: true, version: true, config: true },
    }),
  ]);

  if (!project || !definition) throw new UsageError('The verification workflow is not set up');

  const bucketName = AwsS3FileConfig.getBucketName(process.env);

  // The photos of a real person: nowhere but the bucket, and never as they are.
  if (!bucketName || !isFileEncryptionOn(process.env)) {
    throw new UsageError(
      'Photos are imported only into a bucket, encrypted: AWS_S3_BUCKET_NAME and FILE_ENCRYPTION_KEYS are needed',
    );
  }

  const keptDays = readDays('KYC_DELETE_DECIDED_AFTER_DAYS', undefined).days;

  if (keptDays) {
    say(
      `KYC_DELETE_DECIDED_AFTER_DAYS is ${keptDays}: a verification decided longer ago than that ` +
        'is deleted again within the hour.',
    );
  }

  const apiUrl = process.env.APP_API_URL;

  return {
    projectId: project.id,
    customer: project.customer,
    definition,
    bucketName,
    // What a case holds once its person has opened the verification page, so that an imported
    // case reads like the finished ones beside it.
    pageState: {
      customerName: project.customer.displayName,
      ...(apiUrl && {
        collectionFlow: buildCollectionFlowState({
          apiUrl,
          steps: [],
          additionalInformation: { customerCompany: project.customer.displayName },
        }),
      }),
    },
  };
};

type TSetup = Awaited<ReturnType<typeof findSetup>>;

const findImported = async (
  client: PrismaClient | TTransaction,
  { projectId }: TSetup,
  { provider, reference }: Pick<IImportedVerification, 'provider' | 'reference'>,
) =>
  await client.workflowRuntimeData.findFirst({
    where: {
      projectId,
      workflowDefinition: { name: KYC_LINK_WORKFLOW_NAME },
      AND: [
        {
          context: {
            path: ['metadata', IMPORTED_FROM_FIELD, 'provider'],
            equals: provider,
          },
        },
        {
          context: {
            path: ['metadata', IMPORTED_FROM_FIELD, 'reference'],
            equals: reference,
          },
        },
      ],
    },
    select: { id: true, state: true },
  });

const fromImport = ({
  provider,
  reference,
}: Pick<IImportedVerification, 'provider' | 'reference'>) => [
  { detail: { path: ['provider'], equals: provider } },
  { detail: { path: ['reference'], equals: reference } },
];

/**
 * Whether an earlier run imported this verification. The audit log says so also after the case
 * was deleted, which is the one time it matters: the person, or a retention rule, had it removed.
 */
const wasImported = async (
  client: PrismaClient | TTransaction,
  { projectId }: TSetup,
  record: Pick<IImportedVerification, 'provider' | 'reference'>,
) =>
  (await client.verificationAuditEvent.count({
    where: { projectId, action: AuditAction.IMPORTED, AND: fromImport(record) },
  })) > 0;

/**
 * Taken before anything of a line is looked up or written, and held to the end of its
 * transaction: one for the provider's reference, so that two runs do not import it twice, and
 * the one a new verification of the person takes too (see VerificationService.create).
 */
const lockLine = async (
  transaction: TTransaction,
  projectId: string,
  { provider, reference, userId }: Pick<IImportedVerification, 'provider' | 'reference' | 'userId'>,
) => {
  for (const key of [
    `verification-import:${projectId}:${provider}:${reference}`,
    `verification:${projectId}:${userId}`,
  ]) {
    await transaction.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))::text`;
  }
};

/** The person the product's id names, made if this is the first that is known of them. */
const findOrCreateEndUser = async (
  transaction: TTransaction,
  projectId: string,
  { userId, email, properties }: IImportedVerification,
) => {
  const name = {
    firstName: properties.firstName ?? '',
    lastName: properties.lastName ?? '',
  };
  const endUser = await transaction.endUser.findFirst({
    where: { correlationId: userId, projectId },
    select: { id: true, email: true },
  });

  if (!endUser) {
    const created = await transaction.endUser.create({
      data: { correlationId: userId, ...name, email, projectId },
      select: { id: true },
    });

    return created.id;
  }

  // What is known of the person already stays: the name from the document only fills in for a
  // person without one, as it does after the service's own reading of a document.
  if (name.firstName || name.lastName) {
    await transaction.endUser.updateMany({
      where: { id: endUser.id, projectId, firstName: '', lastName: '' },
      data: name,
    });
  }

  if (email && !endUser.email) {
    await transaction.endUser.update({
      where: { id: endUser.id },
      data: { email },
    });
  }

  return endUser.id;
};

const PHOTO_FILES: Record<
  TPhotoSide,
  { type: DocumentFileType; variant: DocumentFileVariant; isSelfie: boolean }
> = {
  front: {
    type: DocumentFileType.document,
    variant: DocumentFileVariant.front,
    isSelfie: false,
  },
  back: {
    type: DocumentFileType.document,
    variant: DocumentFileVariant.back,
    isSelfie: false,
  },
  selfie: {
    type: DocumentFileType.selfie,
    variant: DocumentFileVariant.other,
    isSelfie: true,
  },
};

// The provider's own records of a verification. No part of the case's documents, so neither a
// reviewer's page nor the product's details show them; deleting the case deletes them.
const PROVIDER_RECORD = 'provider_record';

const importOne = async (
  client: PrismaClient,
  setup: TSetup,
  record: IImportedVerification,
  importedAt: Date,
  alsoDeleted: boolean,
) => {
  const { projectId, customer, definition, bucketName, pageState } = setup;
  const storedNames: string[] = [];

  const run = async (transaction: TTransaction) => {
    await lockLine(transaction, projectId, record);

    const existing = await findImported(transaction, setup, record);

    if (existing) return { result: Result.ALREADY_IMPORTED, ...existing };

    if (!alsoDeleted && (await wasImported(transaction, setup, record))) {
      return { result: Result.DELETED_SINCE, id: undefined, state: undefined };
    }

    const endUserId = await findOrCreateEndUser(transaction, projectId, record);
    const state = record.decision;
    const context = (documents: unknown[]) =>
      ({
        entity: {
          type: 'individual',
          id: record.userId,
          ballerineEntityId: endUserId,
          data: { ...(record.email !== undefined && { email: record.email }) },
        },
        documents,
        metadata: {
          customerId: customer.id,
          customerNormalizedName: customer.name,
          customerName: customer.displayName,
          ...(process.env.COLLECTION_FLOW_URL && {
            collectionFlowUrl: process.env.COLLECTION_FLOW_URL,
          }),
          ...(process.env.WEB_UI_SDK_URL && { webUiSDKUrl: process.env.WEB_UI_SDK_URL }),
          [IMPORTED_FROM_FIELD]: toImportedFrom(record, importedAt),
        },
        ...pageState,
      } as unknown as Prisma.InputJsonValue);
    const verification = await transaction.workflowRuntimeData.create({
      data: {
        endUserId,
        workflowDefinitionId: definition.id,
        workflowDefinitionVersion: definition.version,
        context: context([]),
        ...(definition.config !== null && {
          config: definition.config as Prisma.InputJsonValue,
        }),
        state,
        status: WorkflowRuntimeDataStatus.completed,
        tags: [state],
        createdAt: record.decidedAt,
        resolvedAt: record.decidedAt,
        projectId,
      },
      select: { id: true },
    });

    const createDocument = async (category: string, type: string) =>
      await transaction.document.create({
        data: {
          category,
          type,
          issuingVersion: '1',
          issuingCountry: 'ZZ',
          version: 1,
          status: DocumentStatus.provided,
          properties: {},
          endUserId,
          workflowRuntimeDataId: verification.id,
          projectId,
        },
        select: { id: true },
      });
    // Stored as an upload is (see FileService): under the document it belongs to, with a name
    // that says nothing, encrypted on its way into the bucket.
    const storeFile = async (
      documentId: string,
      file: IImportedFile,
      fileName: string,
      link: {
        type: DocumentFileType;
        variant: DocumentFileVariant;
        page: number;
      },
    ) => {
      const fileNameInBucket = `${customer.name}/${documentId}/${randomUUID()}.${file.extension}`;

      storedNames.push(fileNameInBucket);
      await putInBucket(getBucketClient(), {
        bucketName,
        fileNameInBucket,
        content: file.content,
        mimeType: file.mimeType,
      });

      const stored = await transaction.file.create({
        data: {
          uri: fileNameInBucket,
          fileNameOnDisk: fileNameInBucket,
          fileNameInBucket,
          userId: documentId,
          mimeType: file.mimeType,
          fileName,
          projectId,
        },
        select: { id: true },
      });

      await transaction.documentFile.create({
        data: { ...link, documentId, fileId: stored.id, projectId },
      });

      return stored.id;
    };

    const kind = record.documentKind;
    const fileIds: Partial<Record<TPhotoSide, string>> = {};

    for (const photo of record.photos) {
      const { type, variant, isSelfie } = PHOTO_FILES[photo.side];
      const document = await createDocument(
        isSelfie ? 'selfie' : kind,
        isSelfie ? 'selfie' : `${kind}_${photo.side}`,
      );

      fileIds[photo.side] = await storeFile(
        document.id,
        photo,
        `${kind}_${photo.side}.${photo.extension}`,
        { type, variant, page: 1 },
      );
    }

    if (record.attachments.length) {
      const document = await createDocument(PROVIDER_RECORD, PROVIDER_RECORD);

      for (const [index, attachment] of record.attachments.entries()) {
        await storeFile(document.id, attachment, attachment.name, {
          type: DocumentFileType.other,
          variant: DocumentFileVariant.other,
          page: index + 1,
        });
      }
    }

    await transaction.workflowRuntimeData.update({
      where: { id: verification.id },
      data: {
        context: context([toImportedDocument(record, fileIds, importedAt)]),
        // When it was decided, so that a rule that deletes decided verifications after a number
        // of days counts from the decision and not from the import.
        updatedAt: record.decidedAt,
      },
    });
    await transaction.verificationAuditEvent.create({
      data: {
        projectId,
        verificationId: verification.id,
        action: AuditAction.IMPORTED,
        actorType: ActorType.SYSTEM,
        // The reference too: it is what a later run knows a deleted verification by.
        detail: { provider: record.provider, reference: record.reference },
      },
    });

    return { result: Result.IMPORTED, id: verification.id, state };
  };

  /**
   * After a failure: what became of the files this run stored. The answer to the last step can
   * be lost while the step itself succeeds, so the files are judged by the database, not by the
   * error: one that has a record belongs to a case and stays, one without is removed.
   */
  const settle = async () =>
    await client.$transaction(
      async transaction => {
        // Waits for the failed transaction to end, should it still be on its way.
        await lockLine(transaction, projectId, record);

        const recorded = new Set(
          (
            await transaction.file.findMany({
              where: { projectId, fileNameInBucket: { in: storedNames } },
              select: { fileNameInBucket: true },
            })
          ).map(file => file.fileNameInBucket),
        );

        for (const fileNameInBucket of storedNames.filter(name => !recorded.has(name))) {
          await deleteFromBucket(getBucketClient(), { bucketName, fileNameInBucket }).catch(() =>
            say(`A stored file of a failed line could not be removed: ${fileNameInBucket}`),
          );
        }

        const imported = recorded.size ? await findImported(transaction, setup, record) : null;

        return imported ? { result: Result.IMPORTED, ...imported } : undefined;
      },
      { maxWait: 60_000, timeout: 300_000 },
    );

  try {
    return await client.$transaction(run, { maxWait: 60_000, timeout: 300_000 });
  } catch (error) {
    if (!storedNames.length) throw error;

    let settled: Awaited<ReturnType<typeof settle>>;

    try {
      settled = await settle();
    } catch {
      // The database does not answer. The files stay, since a case may hold them.
      say(
        `Not known whether these stored files are in use; they were kept: ${storedNames.join(' ')}`,
      );

      throw error;
    }

    if (settled) return settled;

    throw error;
  }
};

/** What a run would do with a line, without doing it. */
const preview = async (
  client: PrismaClient,
  setup: TSetup,
  record: IImportedVerification,
  alsoDeleted: boolean,
) => {
  const existing = await findImported(client, setup, record);

  if (existing) return { result: Result.ALREADY_IMPORTED, ...existing };

  if (!alsoDeleted && (await wasImported(client, setup, record))) {
    return { result: Result.DELETED_SINCE, id: undefined, state: undefined };
  }

  return { result: Result.WOULD_IMPORT, id: undefined, state: record.decision };
};

/** What went wrong, without anything the failed line holds. */
const describeError = (error: unknown) => {
  if (error instanceof ImportError) return error.message;

  if (!(error instanceof Error)) return 'unknown error';

  const code = (error as { code?: unknown }).code;

  return typeof code === 'string' ? `${error.name} ${code}` : error.name;
};

const run = async (client: PrismaClient, args: string[]) => {
  const unknown = args.find(arg => !['--dry-run', '--also-deleted'].includes(arg));

  if (unknown) throw new UsageError(`Unknown argument: ${unknown}`);

  if (process.stdin.isTTY) throw new UsageError('The verifications are read from the input');

  const isDryRun = args.includes('--dry-run');
  const alsoDeleted = args.includes('--also-deleted');
  const setup = await findSetup(client);
  const importedAt = new Date();
  const report: IReportLine[] = [];
  const seen = new Set<string>();
  let line = 0;

  say(
    `${isDryRun ? 'Checking' : 'Importing'} for ${setup.customer.displayName} (project ${
      setup.projectId
    })`,
  );

  for await (const text of createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })) {
    line++;

    if (!text.trim()) continue;

    let record: IImportedVerification | undefined;

    try {
      record = await toImportedVerification(text);

      const key = `${record.provider} ${record.reference}`;

      if (seen.has(key))
        throw new ImportError('the same provider and reference as an earlier line');

      seen.add(key);

      const outcome = isDryRun
        ? await preview(client, setup, record, alsoDeleted)
        : await importOne(client, setup, record, importedAt, alsoDeleted);

      report.push({
        line,
        userId: record.userId,
        reference: record.reference,
        result: outcome.result,
        verificationId: outcome.id,
        status: outcome.state ?? undefined,
      });
    } catch (error) {
      const result = error instanceof ImportError ? Result.INVALID : Result.FAILED;

      say(`line ${line}: ${describeError(error)}`);
      report.push({
        line,
        userId: record?.userId,
        reference: record?.reference,
        result,
      });
    }
  }

  // Neither an id of the product's nor a reference holds a comma, a quote or a line break (see
  // their patterns), so the fields need no quoting.
  process.stdout.write('line,userId,reference,result,verificationId,status\n');

  for (const entry of report) {
    process.stdout.write(
      [
        entry.line,
        entry.userId ?? '',
        entry.reference ?? '',
        entry.result,
        entry.verificationId ?? '',
        entry.status ?? '',
      ].join(',') + '\n',
    );
  }

  const count = (result: TResult) => report.filter(entry => entry.result === result).length;
  const notImported = count(Result.INVALID) + count(Result.FAILED);

  say(
    [
      `${report.length} lines:`,
      isDryRun
        ? `${count(Result.WOULD_IMPORT)} would be imported`
        : `${count(Result.IMPORTED)} imported`,
      `${count(Result.ALREADY_IMPORTED)} imported before`,
      `${count(Result.DELETED_SINCE)} deleted since an earlier import`,
      `${count(Result.INVALID)} not valid`,
      `${count(Result.FAILED)} failed`,
    ].join(' '),
  );

  if (notImported) process.exitCode = 1;
};

const main = async () => {
  const client = new PrismaClient();

  try {
    await run(client, process.argv.slice(2));
  } finally {
    await client.$disconnect();
  }
};

main().catch(error => {
  if (error instanceof UsageError) {
    console.error(`${error.message}\n\n${USAGE}`);
  } else {
    console.error(describeError(error));
  }

  process.exit(1);
});
