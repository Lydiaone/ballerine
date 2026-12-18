import { DocumentRepository } from '@/document/document.repository';
import { deleteStoredFile } from '@/collection-flow/verification/erasure/stored-file';
import { DocumentService } from '@/document/document.service';
import { TProjectId } from '@/types';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  DocumentDecision,
  DocumentStatus,
  Prisma,
  WorkflowRuntimeData,
  WorkflowRuntimeDataStatus,
} from '@prisma/client';
import { CreateDocumentDto } from '../dto/create-document.dto';
import {
  beginTransactionIfNotExistCurry,
  defaultPrismaTransactionOptions,
} from '@/prisma/prisma.util';
import { PrismaService } from '@/prisma/prisma.service';
import { CollectionFlowDocumentModel } from '../models/collection-flow-document.model';
import { CollectionFlowFileModel } from '../models/collection-flow-file.model';
import { validate } from 'class-validator';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { isObject } from '@ballerine/common';
import { DocumentFileRepository } from '@/document-file/document-file.repository';
import { CreateDocumentFileSchema } from '@/document-file/dtos/document-file.dto';
import { Static } from '@sinclair/typebox';
import {
  assertDescribedDocuments,
  getDecidedFileIds,
  mergeSubmittedDocuments,
  toSubmittedDocuments,
} from '../submitted-documents';
import { isKybCollectionFlowEnabled } from '../kyb-collection-flow.guard';
import { toCheckedUpload } from '../uploaded-file';
import { CONSENT_MISSING_MESSAGE, getConsent } from '../verification/consent';
import { AWAITING_USER_STATES, KYC_LINK_WORKFLOW_NAME } from '../verification/verification.consts';

// Uploads, not the documents a case lists: each photo is an upload, and so is each retake a
// reviewer asked for. Enough for a verification and a few rounds of retakes.
const MAX_CASE_UPLOADS = 30;

/** What the rules below need to know about a case. */
type TCase = Pick<WorkflowRuntimeData, 'status' | 'state' | 'context'>;

@Injectable()
export class CollectionFlowDocumentsService {
  constructor(
    protected readonly prismaService: PrismaService,
    protected readonly documentRepository: DocumentRepository,
    protected readonly documentService: DocumentService,
    protected readonly documentFileRepository: DocumentFileRepository,
    protected readonly appLogger: AppLoggerService,
  ) {}

  async getDocuments(workflowId: string, projectIds: TProjectId[]) {
    const allDocuments = await this.documentRepository.findManyWithFiles(projectIds, {
      where: {
        workflowRuntimeDataId: workflowId,
      },
    });

    const latestDocuments = this.documentService.getLatestDocumentVersions(allDocuments);

    return Promise.all(
      latestDocuments.map(document =>
        this.serializeDocumentWithFiles(
          document as NonNullable<Awaited<ReturnType<typeof this.documentService.create>>>,
        ),
      ),
    );
  }

  /**
   * A document of the given case. An end user's token gives access to one case, while a project
   * is shared by all end users of a customer: a lookup by project alone would hand one person's
   * documents to another. A document of another case is reported as not found.
   */
  private async findCaseDocument(
    documentId: string,
    workflowId: string,
    projectId: TProjectId,
    transaction?: Prisma.TransactionClient,
  ) {
    const document = await this.documentRepository.findByIdWithFiles(
      documentId,
      [projectId],
      {} as Prisma.DocumentFindFirstArgs,
      transaction ?? this.prismaService,
    );

    if (!document || !workflowId || document.workflowRuntimeDataId !== workflowId) {
      throw new NotFoundException(`Document with id ${documentId} not found`);
    }

    return document;
  }

  async getDocumentById(documentId: string, workflowId: string, projectId: TProjectId) {
    return this.serializeDocumentWithFiles(
      await this.findCaseDocument(documentId, workflowId, projectId),
    );
  }

  /**
   * Outside the KYB flow a case takes changes from the end user only while it waits for them:
   * before they hand it in, and when a reviewer asked for new photos. While it is being reviewed
   * and after a decision, what is looked at or was decided on stays as it is. (The KYB flow
   * closes a case while it waits for new documents, so there the case stays open to them.)
   */
  private assertOpenToEndUser({ status, state }: Pick<TCase, 'status' | 'state'>) {
    if (isKybCollectionFlowEnabled()) return;

    if (
      status !== WorkflowRuntimeDataStatus.active ||
      !AWAITING_USER_STATES.includes(state ?? '')
    ) {
      throw new ConflictException(
        'This case does not wait for the person and can no longer be changed.',
      );
    }
  }

  /** The case an end user's request is about, if it still takes changes from them. */
  private async getCase(workflowId: string, projectId: TProjectId) {
    const workflow = await this.prismaService.workflowRuntimeData.findFirst({
      where: { id: workflowId, projectId },
      select: {
        endUserId: true,
        businessId: true,
        status: true,
        state: true,
        context: true,
        workflowDefinition: { select: { name: true } },
      },
    });

    if (!workflow) {
      throw new NotFoundException('Case not found');
    }

    this.assertOpenToEndUser(workflow);

    return workflow;
  }

  /** A verification takes photos only once the person has agreed to it. */
  private assertConsent(workflow: { context: unknown; workflowDefinition?: { name: string } }) {
    if (
      workflow.workflowDefinition?.name === KYC_LINK_WORKFLOW_NAME &&
      !getConsent(workflow.context)
    ) {
      throw new ForbiddenException(CONSENT_MISSING_MESSAGE);
    }
  }

  /**
   * Turns the context an end user sends into the documents of their case: the ones they uploaded
   * (see toSubmittedDocuments) put in place of their earlier entries (see
   * mergeSubmittedDocuments). The result is the whole list, to be stored as it is.
   *
   * The caller holds the lock on the case from reading it until the list is stored, in one
   * transaction. Otherwise a decision a reviewer makes in between would be overwritten by a list
   * worked out before it.
   */
  async toSubmittedDocumentsContext(
    context: unknown,
    lockedCase: TCase & { id: string },
    projectId: TProjectId,
    transaction: Prisma.TransactionClient,
  ) {
    this.assertOpenToEndUser(lockedCase);

    const documents = await this.documentRepository.findManyWithFiles(
      [projectId],
      { where: { workflowRuntimeDataId: lockedCase.id } },
      transaction,
    );
    const caseFileIds = new Set(
      documents.flatMap(document =>
        (document as unknown as { files: Array<{ fileId: string }> }).files.map(
          file => file.fileId,
        ),
      ),
    );
    const submitted = toSubmittedDocuments(context, caseFileIds);
    const workflow = await transaction.workflowRuntimeData.findFirst({
      where: { id: lockedCase.id, projectId },
      select: { workflowDefinition: { select: { name: true, documentsSchema: true } } },
    });

    if (workflow?.workflowDefinition.name === KYC_LINK_WORKFLOW_NAME) {
      assertDescribedDocuments(submitted.documents, workflow.workflowDefinition.documentsSchema);
    }

    return {
      documents: mergeSubmittedDocuments(
        (lockedCase.context as { documents?: unknown } | null)?.documents,
        submitted.documents,
      ),
    };
  }

  async createDocument({
    data,
    file,
    workflowId,
    endUserId,
    projectId,
  }: {
    data: CreateDocumentDto;
    workflowId: string;
    /** The end user of the token, when it has one. */
    endUserId?: string | null;
    file: Express.Multer.File;
    projectId: TProjectId;
  }) {
    const beginTransactionIfNotExist = beginTransactionIfNotExistCurry({
      prismaService: this.prismaService,
      options: defaultPrismaTransactionOptions,
    });

    // The document belongs to the case's own end user or business, whatever the request names.
    const owner = await this.getCase(workflowId, projectId);

    if (
      !isKybCollectionFlowEnabled() &&
      (await this.prismaService.document.count({
        where: { workflowRuntimeDataId: workflowId, projectId },
      })) >= MAX_CASE_UPLOADS
    ) {
      throw new BadRequestException('This case cannot hold more documents.');
    }
    const isForCaseBusiness = Boolean(data.businessId) && data.businessId === owner.businessId;
    const isForCaseEndUser =
      Boolean(data.endUserId) &&
      (data.endUserId === (endUserId ?? owner.endUserId) ||
        // A person of the case's business, such as a director.
        (Boolean(owner.businessId) &&
          (await this.prismaService.endUsersOnBusinesses.count({
            where: {
              businessId: owner.businessId as string,
              endUserId: data.endUserId,
            },
          })) > 0));

    if (!isForCaseEndUser && !isForCaseBusiness) {
      throw new ForbiddenException('A document can only be added for the case it belongs to.');
    }

    this.assertConsent(owner);

    if (!isKybCollectionFlowEnabled()) file = await toCheckedUpload(file);

    const storedFileIds: string[] = [];

    return this.removingStoredFilesOnFailure(storedFileIds, projectId, () =>
      beginTransactionIfNotExist(async transaction => {
        // One document of a category and type per case: a person verified a second time uploads
        // the same kinds of document again.
        const isDocumentUnique = await this.documentService.checkDocumentUniqueness(
          {
            category: data.category,
            type: data.type,
            businessId: data.businessId,
            endUserId: data.endUserId,
            version: 1,
            workflowRuntimeDataId: workflowId,
          },
          [projectId],
          transaction,
        );

        if (!isDocumentUnique) {
          this.appLogger.error(
            `Document with following data already exists: ${JSON.stringify({
              category: data.category,
              type: data.type,
              businessId: data.businessId,
              endUserId: data.endUserId,
              version: 1,
            })}`,
          );

          throw new ConflictException(
            `Document with provided data already exists. Please update the existing document instead.`,
          );
        }

        const document = await this.documentService.create(
          {
            type: data.type,
            category: data.category,
            issuingVersion: data.issuingVersion,
            issuingCountry: data.issuingCountry,
            workflowRuntimeDataId: workflowId,
            version: 1,
            status: DocumentStatus.provided,
            comment: undefined,
            properties: {},
            metadata: {
              type: data.documentType,
              variant: data.documentVariant,
              page: Number(data.page),
            },
            endUserId: data.endUserId,
            businessId: data.businessId,
            file,
            projectId,
          },
          {} as Prisma.DocumentCreateArgs,
          transaction,
          storedFileIds,
        );

        if (!document) {
          throw new InternalServerErrorException('Failed to create document');
        }

        const serializedDocument = await this.serializeDocument(document);

        return serializedDocument;
      }),
    );
  }

  /**
   * Runs an upload, and should it fail once its photo is stored, removes the photo and its
   * record again: they are written outside the upload's transaction, and would otherwise stay
   * behind, kept under a document that was never added, where deleting the case cannot find them.
   */
  private async removingStoredFilesOnFailure<T>(
    storedFileIds: string[],
    projectId: TProjectId,
    upload: () => Promise<T>,
  ) {
    try {
      return await upload();
    } catch (error) {
      if (storedFileIds.length) {
        const files = await this.prismaService.file
          .findMany({
            where: { id: { in: storedFileIds }, projectId },
            select: { id: true, fileNameOnDisk: true, fileNameInBucket: true },
          })
          .catch(() => []);

        for (const file of files) {
          try {
            await deleteStoredFile(file);
            await this.prismaService.file.delete({ where: { id: file.id } });
          } catch (cleanupError) {
            this.appLogger.error('A photo of a failed upload could not be removed', {
              fileId: file.id,
              error: cleanupError instanceof Error ? cleanupError.name : 'unknown',
            });
          }
        }
      }

      throw error;
    }
  }

  async reuploadDocument({
    documentId,
    file,
    metadata,
    workflowId,
    projectId,
    // None by default: the work below then runs in a transaction of its own.
    transaction,
  }: {
    documentId: string;
    file: Express.Multer.File;
    metadata: Omit<Static<typeof CreateDocumentFileSchema>, 'documentId' | 'fileId' | 'projectId'>;
    workflowId: string;
    projectId: TProjectId;
    transaction?: Prisma.TransactionClient;
  }) {
    const beginTransactionIfNotExist = beginTransactionIfNotExistCurry({
      prismaService: this.prismaService,
      options: defaultPrismaTransactionOptions,
      transaction,
    });

    const storedFileIds: string[] = [];

    return this.removingStoredFilesOnFailure(storedFileIds, projectId, () =>
      beginTransactionIfNotExist(async transaction => {
        // Held until the new photo is in: deleting the case waits for it, and a photo that comes
        // after the case was deleted finds no case.
        const locked = await transaction.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "WorkflowRuntimeData" WHERE id = ${workflowId} FOR SHARE`;

        if (!locked.length) throw new NotFoundException('Case not found');

        const document = await this.findCaseDocument(documentId, workflowId, projectId);

        if (!isKybCollectionFlowEnabled()) {
          // A photo a reviewer approved or rejected stays the photo they saw.
          const workflow = await this.getCase(workflowId, projectId);
          const decidedFileIds = getDecidedFileIds(
            (workflow.context as { documents?: unknown } | null)?.documents,
          );
          const isDecided =
            document.decision === DocumentDecision.approved ||
            document.decision === DocumentDecision.rejected ||
            (document as unknown as { files: Array<{ fileId: string }> }).files.some(file =>
              decidedFileIds.has(file.fileId),
            );

          if (isDecided) {
            throw new ConflictException(
              `The document ${documentId} has been reviewed and can no longer be changed.`,
            );
          }

          this.assertConsent(workflow);

          file = await toCheckedUpload(file);
        }

        const latestDocument = await this.getLatestDocumentVersion(
          {
            type: document.type,
            category: document.category,
            endUserId: document.endUserId!,
            businessId: document.businessId!,
            workflowRuntimeDataId: workflowId,
          },
          projectId,
          transaction,
        );

        if (document.decision === DocumentDecision.revisions) {
          if (latestDocument && document.version + 1 <= latestDocument.version) {
            throw new ConflictException(
              `Re-uploading document with id ${documentId} is not allowed. Expected new version ${
                document.version + 1
              } is not the latest version. Latest version is ${latestDocument.version}.`,
            );
          }

          this.appLogger.log(
            `Document with id ${documentId} is in revisions decision. Creating new document with id ${
              document.id
            } and version ${document.version + 1}`,
          );

          const newDocument = await this.documentService.create(
            {
              type: document.type,
              category: document.category,
              issuingVersion: document.issuingVersion,
              issuingCountry: document.issuingCountry,
              version: document.version + 1,
              status: DocumentStatus.provided,
              properties: isObject(document.properties) ? document.properties : {},
              metadata,
              comment: undefined,
              file,
              projectId,
              workflowRuntimeDataId: workflowId,
              ...(document.businessId && { businessId: document.businessId }),
              ...(document.endUserId && { endUserId: document.endUserId }),
            },
            {} as Prisma.DocumentCreateArgs,
            transaction,
            storedFileIds,
          );

          if (!newDocument) {
            throw new InternalServerErrorException('Failed to create new document');
          }

          const serializedDocument = await this.serializeDocumentWithFiles(newDocument);

          return serializedDocument;
        } else {
          await this.deleteDocumentFiles(documentId, workflowId, projectId, transaction);

          await this.documentService.createDocumentFile(
            documentId,
            {
              file,
              metadata,
            },
            projectId,
            transaction,
            storedFileIds,
          );

          await this.documentService.updateById(
            documentId,
            [projectId],
            {
              status: DocumentStatus.provided,
              decision: null,
              decisionReason: null,
              comment: null,
            },
            {} as Prisma.DocumentUpdateManyArgs,
            transaction,
          );

          const updatedDocument = await this.documentRepository.findByIdWithFiles(
            documentId,
            [projectId],
            {} as Prisma.DocumentFindFirstArgs,
            transaction,
          );

          if (!updatedDocument) {
            throw new InternalServerErrorException('Failed to update document');
          }

          const serializedDocument = await this.serializeDocumentWithFiles(updatedDocument);

          return serializedDocument;
        }
      }),
    );
  }

  private async getLatestDocumentVersion(
    {
      type,
      category,
      endUserId,
      businessId,
      workflowRuntimeDataId,
    }: {
      type: string;
      category: string;
      endUserId: string;
      businessId: string;
      workflowRuntimeDataId: string;
    },
    projectId: TProjectId,
    transaction: Prisma.TransactionClient,
  ) {
    const beginTransactionIfNotExist = beginTransactionIfNotExistCurry({
      prismaService: this.prismaService,
      options: defaultPrismaTransactionOptions,
      transaction,
    });

    return beginTransactionIfNotExist(async transaction => {
      const documents = await this.documentRepository.findMany(
        [projectId],
        {
          where: {
            type,
            category,
            businessId,
            endUserId,
            workflowRuntimeDataId,
          },
        },
        transaction,
      );

      const latestDocuments = this.documentService.getLatestDocumentVersions(documents);

      const lastDocument = latestDocuments[0];

      return lastDocument;
    });
  }

  private async serializeDocument(
    document: NonNullable<Awaited<ReturnType<typeof this.documentService.create>>>,
  ): Promise<CollectionFlowDocumentModel> {
    const serializedDocument = new CollectionFlowDocumentModel();
    serializedDocument.id = document.id;
    serializedDocument.businessId = document.businessId;
    serializedDocument.endUserId = document.endUserId;
    serializedDocument.category = document.category;
    serializedDocument.type = document.type;
    serializedDocument.version = document.version;
    serializedDocument.decision = document.decision;
    serializedDocument.status = document.status;
    serializedDocument.decisionReason = document.decisionReason;
    serializedDocument.comment = document.comment;

    const errors = await validate(serializedDocument);

    if (errors.length > 0) {
      this.appLogger.error(
        `Failed to serialize document. Errors: ${errors.map(error => error.toString()).join(', ')}`,
      );

      throw new InternalServerErrorException({
        message: 'Failed to serialize document.',
      });
    }

    return serializedDocument;
  }

  private async serializeDocumentWithFiles(
    document: NonNullable<Awaited<ReturnType<typeof this.documentService.create>>>,
  ): Promise<CollectionFlowDocumentModel> {
    const serializedDocumentWithFiles = await this.serializeDocument(document);

    serializedDocumentWithFiles.files = document.files.map(file => {
      const fileModel = new CollectionFlowFileModel();
      fileModel.id = file.id;
      fileModel.fileId = file.fileId;
      fileModel.documentId = document.id;
      fileModel.name = file.file.fileName;
      fileModel.mimeType = file.file.mimeType;
      fileModel.uri = file.file.uri;
      fileModel.createdAt = file.file.createdAt;

      return fileModel;
    });

    const errors = await validate(serializedDocumentWithFiles);

    if (errors.length > 0) {
      this.appLogger.error(
        `Failed to serialize document with files. Errors: ${errors
          .map(error => error.toString())
          .join(', ')}`,
      );

      throw new InternalServerErrorException({
        message: 'Failed to serialize document with files.',
      });
    }

    return serializedDocumentWithFiles;
  }

  async deleteDocument(
    documentId: string,
    workflowId: string,
    projectId: TProjectId,
    transaction?: Prisma.TransactionClient,
  ) {
    const document = await this.findCaseDocument(documentId, workflowId, projectId, transaction);

    const beginTransactionIfNotExist = beginTransactionIfNotExistCurry({
      prismaService: this.prismaService,
      options: defaultPrismaTransactionOptions,
      transaction,
    });

    return beginTransactionIfNotExist(async transaction => {
      const latestDocument = await this.getLatestDocumentVersion(
        {
          type: document.type,
          category: document.category,
          endUserId: document.endUserId!,
          businessId: document.businessId!,
          workflowRuntimeDataId: workflowId,
        },
        projectId,
        transaction,
      );

      if (latestDocument && document.version < latestDocument.version) {
        throw new ConflictException(
          `Deleting document with id ${documentId} is not allowed. Document version ${document.version} is not the latest version. Latest version is ${latestDocument?.version}.`,
        );
      }

      await this.documentService.deleteByIds(
        [documentId],
        [projectId],
        {} as Prisma.DocumentDeleteManyArgs,
        transaction,
      );

      // Without the files: the full form of a document carries links to download them.
      return this.serializeDocument(document);
    });
  }

  async deleteDocumentFiles(
    documentId: string,
    workflowId: string,
    projectId: TProjectId,
    transaction?: Prisma.TransactionClient,
  ) {
    await this.findCaseDocument(documentId, workflowId, projectId, transaction);

    const beginTransactionIfNotExist = beginTransactionIfNotExistCurry({
      prismaService: this.prismaService,
      options: defaultPrismaTransactionOptions,
      transaction,
    });

    return beginTransactionIfNotExist(async transaction => {
      await this.documentFileRepository.deleteByDocumentId(
        documentId,
        [projectId],
        {} as Prisma.DocumentFileDeleteManyArgs,
        transaction,
      );
    });
  }
}
