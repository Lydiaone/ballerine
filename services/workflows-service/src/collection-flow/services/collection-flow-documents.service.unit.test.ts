import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import { CollectionFlowDocumentsService } from './collection-flow-documents.service';

const PROJECT = 'project-1';
const MY_CASE = 'case-mine';

// A document of another person's case in the same project.
const theirDocument = {
  id: 'document-theirs',
  workflowRuntimeDataId: 'case-theirs',
  endUserId: 'end-user-theirs',
  businessId: null,
  category: 'passport',
  type: 'passport_front',
  version: 1,
  decision: 'approved',
  status: 'provided',
  decisionReason: null,
  comment: null,
  files: [],
};

const myCase = {
  endUserId: 'end-user-mine',
  businessId: null,
  status: 'active',
  tags: ['manual_review'],
  context: { documents: [] as unknown[] },
};

// A document of my own case, with one photo.
const myDocument = {
  ...theirDocument,
  id: 'document-mine',
  workflowRuntimeDataId: MY_CASE,
  endUserId: 'end-user-mine',
  decision: null,
  files: [
    {
      id: 'f',
      fileId: 'file-1',
      file: {
        uri: 'secret/path',
        fileName: 'id.jpg',
        mimeType: 'image/jpeg',
        createdAt: new Date(0),
      },
    },
  ],
};

const setup = () => {
  const documentRepository = {
    findByIdWithFiles: jest.fn().mockResolvedValue(theirDocument),
    findManyWithFiles: jest.fn().mockResolvedValue([]),
    findMany: jest.fn().mockResolvedValue([]),
  };
  const documentService = {
    getDocumentById: jest.fn().mockResolvedValue(theirDocument),
    checkDocumentUniqueness: jest.fn().mockResolvedValue(true),
    create: jest.fn().mockResolvedValue({ ...theirDocument, id: 'created' }),
    createDocumentFile: jest.fn(),
    updateById: jest.fn(),
    deleteByIds: jest.fn(),
    getLatestDocumentVersions: jest.fn().mockReturnValue([]),
  };
  const documentFileRepository = { deleteByDocumentId: jest.fn() };
  const prismaService = {
    $transaction: (run: (transaction: unknown) => unknown) => run(prismaService),
    workflowRuntimeData: {
      findFirst: jest.fn().mockResolvedValue(myCase),
    },
    document: { count: jest.fn().mockResolvedValue(0) },
    endUsersOnBusinesses: { count: jest.fn().mockResolvedValue(0) },
  };
  const service = new CollectionFlowDocumentsService(
    prismaService as never,
    documentRepository as never,
    documentService as never,
    documentFileRepository as never,
    { error: jest.fn(), log: jest.fn() } as never,
  );

  return {
    service,
    documentService,
    documentFileRepository,
    documentRepository,
    prismaService,
  };
};

const file = {} as Express.Multer.File;

describe('CollectionFlowDocumentsService: one case cannot reach another case', () => {
  it('does not show a document of another case', async () => {
    const { service } = setup();

    await expect(service.getDocumentById(theirDocument.id, MY_CASE, PROJECT)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('does not replace the file of a document of another case', async () => {
    const { service, documentService, documentFileRepository } = setup();

    await expect(
      service.reuploadDocument({
        documentId: theirDocument.id,
        file,
        metadata: { type: 'document', variant: 'front', page: 1 } as never,
        workflowId: MY_CASE,
        projectId: PROJECT,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(documentFileRepository.deleteByDocumentId).not.toHaveBeenCalled();
    expect(documentService.createDocumentFile).not.toHaveBeenCalled();
    expect(documentService.updateById).not.toHaveBeenCalled();
  });

  it('does not delete a document of another case, nor its files', async () => {
    const { service, documentService, documentFileRepository } = setup();

    await expect(service.deleteDocument(theirDocument.id, MY_CASE, PROJECT)).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.deleteDocumentFiles(theirDocument.id, MY_CASE, PROJECT)).rejects.toThrow(
      NotFoundException,
    );
    expect(documentService.deleteByIds).not.toHaveBeenCalled();
    expect(documentFileRepository.deleteByDocumentId).not.toHaveBeenCalled();
  });

  it('does not create a document for another person', async () => {
    const { service, documentService } = setup();

    await expect(
      service.createDocument({
        data: {
          category: 'passport',
          type: 'passport_front',
          endUserId: 'end-user-theirs',
        } as never,
        file,
        workflowId: MY_CASE,
        endUserId: 'end-user-mine',
        projectId: PROJECT,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(documentService.checkDocumentUniqueness).not.toHaveBeenCalled();
    expect(documentService.create).not.toHaveBeenCalled();
  });

  it("creates a document for the case's own person, unique within the case", async () => {
    const { service, documentService } = setup();

    await service.createDocument({
      data: {
        category: 'passport',
        type: 'passport_front',
        endUserId: 'end-user-mine',
      } as never,
      file,
      workflowId: MY_CASE,
      endUserId: 'end-user-mine',
      projectId: PROJECT,
    });

    expect(documentService.checkDocumentUniqueness.mock.calls[0][0]).toMatchObject({
      endUserId: 'end-user-mine',
      workflowRuntimeDataId: MY_CASE,
    });
    expect(documentService.create).toHaveBeenCalledTimes(1);
  });

  it('deletes a document of its own case without returning links to its files', async () => {
    const { service, documentRepository, documentService } = setup();

    documentRepository.findByIdWithFiles.mockResolvedValue({
      ...theirDocument,
      workflowRuntimeDataId: MY_CASE,
      files: [
        {
          id: 'f',
          fileId: 'file-1',
          file: { uri: 'secret/path', fileName: 'id.jpg' },
        },
      ],
    });

    const deleted = await service.deleteDocument(theirDocument.id, MY_CASE, PROJECT);

    expect(documentService.deleteByIds).toHaveBeenCalledTimes(1);
    // The formatted document, which carries download links, is never built.
    expect(documentService.getDocumentById).not.toHaveBeenCalled();
    expect(JSON.stringify(deleted)).not.toContain('secret/path');
  });
});

describe('CollectionFlowDocumentsService: what was decided on stays as it was', () => {
  const reupload = (service: CollectionFlowDocumentsService) =>
    service.reuploadDocument({
      documentId: myDocument.id,
      file,
      metadata: { type: 'document', variant: 'front', page: 1 } as never,
      workflowId: MY_CASE,
      projectId: PROJECT,
    });
  const create = (service: CollectionFlowDocumentsService) =>
    service.createDocument({
      data: { category: 'passport', type: 'passport_front', endUserId: 'end-user-mine' } as never,
      file,
      workflowId: MY_CASE,
      endUserId: 'end-user-mine',
      projectId: PROJECT,
    });
  const listing = {
    documents: [
      {
        category: 'passport',
        type: 'passport',
        pages: [{ ballerineFileId: 'file-1', metadata: {} }],
      },
    ],
  };
  // The case as the caller read it under lock.
  const submitList = (service: CollectionFlowDocumentsService, lockedCase: object = {}) =>
    service.toSubmittedDocumentsContext(
      listing,
      { ...myCase, id: MY_CASE, ...lockedCase } as never,
      PROJECT,
      {} as never,
    );
  const expectNothingReplaced = ({
    documentService,
    documentFileRepository,
  }: ReturnType<typeof setup>) => {
    expect(documentFileRepository.deleteByDocumentId).not.toHaveBeenCalled();
    expect(documentService.createDocumentFile).not.toHaveBeenCalled();
    expect(documentService.updateById).not.toHaveBeenCalled();
    expect(documentService.create).not.toHaveBeenCalled();
  };

  afterEach(() => {
    delete process.env.KYB_COLLECTION_FLOW_ENABLED;
  });

  it('replaces the photo of a document nobody decided on', async () => {
    const context = setup();

    context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
    await reupload(context.service);

    expect(context.documentFileRepository.deleteByDocumentId).toHaveBeenCalledTimes(1);
    expect(context.documentService.createDocumentFile).toHaveBeenCalledTimes(1);
  });

  it.each(['approved', 'rejected'])(
    'does not replace the photo of a document that is %s',
    async decision => {
      const context = setup();

      context.documentRepository.findByIdWithFiles.mockResolvedValue({ ...myDocument, decision });

      await expect(reupload(context.service)).rejects.toThrow(ConflictException);
      expectNothingReplaced(context);
    },
  );

  it('does not replace a photo shown by a document the reviewer approved in the case', async () => {
    const context = setup();

    context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
    context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue({
      ...myCase,
      context: {
        documents: [
          {
            id: 'passport/passport',
            decision: { status: 'approved' },
            pages: [{ ballerineFileId: 'file-1' }],
          },
        ],
      },
    });

    await expect(reupload(context.service)).rejects.toThrow(ConflictException);
    expectNothingReplaced(context);
  });

  it.each(['completed', 'failed'])('takes no documents for a case that is %s', async status => {
    const context = setup();

    context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
    context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);
    context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue({ ...myCase, status });

    await expect(create(context.service)).rejects.toThrow(ConflictException);
    await expect(reupload(context.service)).rejects.toThrow(ConflictException);
    await expect(submitList(context.service, { status })).rejects.toThrow(ConflictException);
    expectNothingReplaced(context);
  });

  it.each(['approved', 'rejected'])(
    'takes no documents for a case that reached %s, even if it was left open',
    async tag => {
      const context = setup();

      context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
      context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);
      context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue({
        ...myCase,
        tags: [tag],
      });

      await expect(create(context.service)).rejects.toThrow(ConflictException);
      await expect(reupload(context.service)).rejects.toThrow(ConflictException);
      await expect(submitList(context.service, { tags: [tag] })).rejects.toThrow(ConflictException);
      expectNothingReplaced(context);
    },
  );

  it('keeps a closed case open to new documents in the KYB flow', async () => {
    const context = setup();

    process.env.KYB_COLLECTION_FLOW_ENABLED = 'true';
    context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue({
      ...myCase,
      status: 'completed',
    });
    await create(context.service);

    expect(context.documentService.create).toHaveBeenCalledTimes(1);
  });

  it('does not take more documents than a case holds', async () => {
    const context = setup();

    context.prismaService.document.count.mockResolvedValue(30);

    await expect(create(context.service)).rejects.toThrow(BadRequestException);
    expect(context.documentService.create).not.toHaveBeenCalled();
  });

  it('returns the whole list of the case with the sent document in place of its earlier entry', async () => {
    const context = setup();
    const fromIntegrator = { id: 'a-uuid', category: 'other', type: 'other' };

    context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);

    const { documents } = await submitList(context.service, {
      context: {
        documents: [
          fromIntegrator,
          {
            id: 'passport/passport',
            decision: { status: 'revision' },
            properties: { firstName: 'Old' },
            pages: [{ ballerineFileId: 'file-old' }],
          },
        ],
      },
    });

    expect(documents).toHaveLength(2);
    expect(documents[0]).toBe(fromIntegrator);
    expect(documents[1]).toMatchObject({
      id: 'passport/passport',
      properties: {},
      pages: [{ ballerineFileId: 'file-1' }],
    });
    expect(documents[1]).not.toHaveProperty('decision');
  });

  it('refuses new photos for a document the reviewer already approved in the case', async () => {
    const context = setup();

    context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);

    await expect(
      submitList(context.service, {
        context: {
          documents: [
            {
              id: 'passport/passport',
              decision: { status: 'approved' },
              pages: [{ ballerineFileId: 'file-old' }],
            },
          ],
        },
      }),
    ).rejects.toThrow(ConflictException);
  });
});
