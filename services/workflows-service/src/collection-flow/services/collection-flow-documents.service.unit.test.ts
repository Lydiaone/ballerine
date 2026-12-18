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
  // Waiting for the person: they have not handed it in yet.
  state: 'awaiting_capture',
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
    // The lock a re-upload takes on its case: the case is there.
    $queryRaw: jest.fn().mockResolvedValue([{ id: MY_CASE }]),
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

// The first bytes of a JPEG: an upload is taken for what its content is.
const file = {
  buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  originalname: 'passport_front.jpeg',
  mimetype: 'text/html',
} as Express.Multer.File;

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

describe('CollectionFlowDocumentsService: a photo for a case that is gone', () => {
  it('is refused before anything is stored', async () => {
    const { service, prismaService, documentService } = setup();

    prismaService.$queryRaw.mockResolvedValue([]);

    await expect(
      service.reuploadDocument({
        documentId: myDocument.id,
        file,
        metadata: { type: 'document', variant: 'front', page: 1 } as never,
        workflowId: MY_CASE,
        projectId: PROJECT,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(documentService.createDocumentFile).not.toHaveBeenCalled();
    expect(documentService.create).not.toHaveBeenCalled();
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
      {
        workflowRuntimeData: {
          findFirst: jest.fn().mockResolvedValue({ workflowDefinition: caseDefinition }),
        },
      } as never,
    );
  // The workflow of the case; a verification takes only the documents its definition describes.
  let caseDefinition: { name: string; documentsSchema?: unknown };

  beforeEach(() => {
    caseDefinition = { name: 'some_workflow' };
  });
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

  describe('a verification', () => {
    const verification = (context: unknown) => ({
      ...myCase,
      context,
      workflowDefinition: { name: 'kyc_link' },
    });

    it('takes no photo before the person agreed to it', async () => {
      const context = setup();

      context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
      context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue(
        verification({ documents: [] }),
      );

      await expect(create(context.service)).rejects.toThrow(/not agreed yet/);
      await expect(reupload(context.service)).rejects.toThrow(/not agreed yet/);
      expect(context.documentService.create).not.toHaveBeenCalled();
      expectNothingReplaced(context);
    });

    it('takes photos once the person agreed', async () => {
      const context = setup();

      context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
      context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue(
        verification({
          documents: [],
          metadata: { consent: { givenAt: '2026-12-11T12:00:00.000Z', version: '2026-12-11' } },
        }),
      );

      await create(context.service);
      await reupload(context.service);

      expect(context.documentService.create).toHaveBeenCalledTimes(1);
      expect(context.documentService.createDocumentFile).toHaveBeenCalledTimes(1);
    });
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
            id: 'passport~passport',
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

  it.each(['manual_review', 'approved', 'rejected'])(
    'takes no documents for a case that reached %s, even if it was left open',
    async state => {
      const context = setup();

      context.documentRepository.findByIdWithFiles.mockResolvedValue(myDocument);
      context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);
      context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue({
        ...myCase,
        state,
      });

      await expect(create(context.service)).rejects.toThrow(ConflictException);
      await expect(reupload(context.service)).rejects.toThrow(ConflictException);
      await expect(submitList(context.service, { state })).rejects.toThrow(ConflictException);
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
            id: 'passport~passport',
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
      id: 'passport~passport',
      properties: {},
      pages: [{ ballerineFileId: 'file-1' }],
    });
    expect(documents[1]).not.toHaveProperty('decision');
  });

  it("takes only the documents a verification's workflow describes", async () => {
    const context = setup();

    context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);
    caseDefinition = {
      name: 'kyc_link',
      documentsSchema: [
        {
          category: 'passport',
          type: 'passport',
          issuer: { country: 'ZZ' },
          issuingVersion: 1,
          version: 1,
        },
      ],
    };

    await expect(submitList(context.service)).resolves.toMatchObject({
      documents: [{ id: 'passport~passport' }],
    });

    caseDefinition = {
      name: 'kyc_link',
      documentsSchema: [
        {
          category: 'id_card',
          type: 'id_card',
          issuer: { country: 'ZZ' },
          issuingVersion: 1,
          version: 1,
        },
      ],
    };

    await expect(submitList(context.service)).rejects.toThrow(/takes no document of the kind/);
  });

  it('refuses an upload that is not a photo or a PDF by its content', async () => {
    const context = setup();
    const page = {
      buffer: Buffer.from('<!doctype html><script src="/x"></script>'),
      originalname: 'photo.jpg',
      mimetype: 'image/jpeg',
    } as Express.Multer.File;

    await expect(
      context.service.createDocument({
        data: { endUserId: 'end-user-mine', category: 'passport', type: 'passport' } as never,
        file: page,
        workflowId: MY_CASE,
        projectId: PROJECT,
      }),
    ).rejects.toThrow(/File type not supported/);
    expect(context.documentService.create).not.toHaveBeenCalled();
  });

  it('refuses new photos for a document the reviewer already approved in the case', async () => {
    const context = setup();

    context.documentRepository.findManyWithFiles.mockResolvedValue([myDocument]);

    await expect(
      submitList(context.service, {
        context: {
          documents: [
            {
              id: 'passport~passport',
              decision: { status: 'approved' },
              pages: [{ ballerineFileId: 'file-old' }],
            },
          ],
        },
      }),
    ).rejects.toThrow(ConflictException);
  });
});
