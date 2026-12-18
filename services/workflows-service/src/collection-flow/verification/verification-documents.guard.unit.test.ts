import { ForbiddenException } from '@nestjs/common';

import { OUTSIDE_VERIFICATIONS, VerificationDocumentsGuard } from './verification-documents.guard';

const setup = ({ cases = 0, documents = 0, documentFiles = 0 } = {}) => {
  const prismaService = {
    workflowRuntimeData: { count: jest.fn().mockResolvedValue(cases) },
    document: { count: jest.fn().mockResolvedValue(documents) },
    documentFile: { count: jest.fn().mockResolvedValue(documentFiles) },
  };

  return { prismaService, guard: new VerificationDocumentsGuard(prismaService as never) };
};

describe('VerificationDocumentsGuard', () => {
  it('lets through what belongs to no verification', async () => {
    const { guard, prismaService } = setup();

    await expect(
      guard.assertOutsideVerifications({
        caseIds: ['kyb-case'],
        documentIds: ['document-1'],
        documentFileIds: ['document-file-1'],
      }),
    ).resolves.toBeUndefined();

    expect(prismaService.workflowRuntimeData.count).toHaveBeenCalledWith({
      where: { id: { in: ['kyb-case'] }, workflowDefinition: { name: 'kyc_link' } },
    });
    expect(prismaService.document.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['document-1'] },
        workflowRuntimeData: { workflowDefinition: { name: 'kyc_link' } },
      },
    });
    expect(prismaService.documentFile.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['document-file-1'] },
        document: { workflowRuntimeData: { workflowDefinition: { name: 'kyc_link' } } },
      },
    });
  });

  it.each([
    ['a verification', { cases: 1 }],
    ["one of a verification's documents", { documents: 1 }],
    ["a page of a verification's document", { documentFiles: 1 }],
  ])('refuses %s', async (_, found) => {
    const { guard } = setup(found);

    await expect(
      guard.assertOutsideVerifications({
        caseIds: ['case'],
        documentIds: ['document'],
        documentFileIds: ['document-file'],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('asks nothing for ids that are missing or no ids at all', async () => {
    const { guard, prismaService } = setup();

    await guard.assertOutsideVerifications({
      caseIds: [undefined, '', 42, 'x'.repeat(300)],
      documentIds: [],
    });

    expect(prismaService.workflowRuntimeData.count).not.toHaveBeenCalled();
    expect(prismaService.document.count).not.toHaveBeenCalled();
    expect(prismaService.documentFile.count).not.toHaveBeenCalled();
  });
});

describe('OUTSIDE_VERIFICATIONS', () => {
  it("keeps documents of other workflows and those of no case, never a verification's", () => {
    expect(OUTSIDE_VERIFICATIONS).toEqual({
      OR: [
        { workflowRuntimeDataId: null },
        { workflowRuntimeData: { workflowDefinition: { name: { not: 'kyc_link' } } } },
      ],
    });
  });
});
