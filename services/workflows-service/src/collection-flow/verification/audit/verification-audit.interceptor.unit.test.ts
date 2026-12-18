import { lastValueFrom, of } from 'rxjs';

import { VerificationAuditInterceptor } from './verification-audit.interceptor';

const REVIEWER = { type: 'user', user: { id: 'reviewer-1' }, projectIds: ['project-1'] };

const setup = ({
  verification = { id: 'case-1', projectId: 'project-1', endUserId: 'user-7' } as unknown,
} = {}) => {
  const prismaService = {
    workflowRuntimeData: {
      findMany: jest.fn().mockResolvedValue(verification ? [verification] : []),
      findFirst: jest
        .fn()
        .mockResolvedValue(
          verification
            ? { ...(verification as object), workflowDefinition: { name: 'kyc_link' } }
            : null,
        ),
    },
    file: {
      findFirst: jest.fn().mockResolvedValue({
        userId: 'document-1',
        documentFiles: [{ document: { workflowRuntimeDataId: 'case-1' } }],
      }),
    },
  };
  const auditService = { record: jest.fn().mockResolvedValue(undefined) };
  const interceptor = new VerificationAuditInterceptor(
    prismaService as never,
    auditService as never,
  );
  const handled = jest.fn(() => of('served'));
  const run = (request: Record<string, unknown>) =>
    interceptor
      .intercept(
        {
          getType: () => 'http',
          switchToHttp: () => ({
            getRequest: () => ({ method: 'GET', user: REVIEWER, ...request }),
          }),
        } as never,
        { handle: handled },
      )
      .then(result => lastValueFrom(result));

  return { prismaService, auditService, handled, run };
};

describe('VerificationAuditInterceptor', () => {
  it('records a reviewer opening a verification', async () => {
    const { auditService, run } = setup();

    await expect(
      run({ route: { path: '/api/v1/internal/workflows/:id' }, params: { id: 'case-1' } }),
    ).resolves.toBe('served');

    expect(auditService.record).toHaveBeenCalledWith([
      {
        projectId: 'project-1',
        verificationId: 'case-1',
        action: 'verification.viewed',
        actor: { type: 'reviewer', id: 'reviewer-1' },
      },
    ]);
  });

  it('records a photo of a verification being opened, with the file', async () => {
    const { auditService, prismaService, run } = setup();

    await run({
      route: { path: '/api/v1/internal/storage/content/:id' },
      params: { id: 'file-9' },
    });

    expect(prismaService.file.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'file-9', projectId: { in: ['project-1'] } } }),
    );
    expect(auditService.record).toHaveBeenCalledWith([
      expect.objectContaining({
        action: 'verification.photo_viewed',
        detail: { fileId: 'file-9' },
      }),
    ]);
  });

  it('records the person being opened', async () => {
    const { auditService, run } = setup();

    await run({ route: { path: '/api/v1/internal/end-users/:id' }, params: { id: 'user-7' } });

    expect(auditService.record).toHaveBeenCalledWith([
      expect.objectContaining({
        action: 'verification.person_viewed',
        detail: { endUserId: 'user-7' },
      }),
    ]);
  });

  it("records each verification of the people read at once, with the person's id", async () => {
    const { auditService, prismaService, run } = setup();

    prismaService.workflowRuntimeData.findMany.mockResolvedValue([
      { id: 'case-1', projectId: 'project-1', endUserId: 'user-7' },
      { id: 'case-2', projectId: 'project-1', endUserId: 'user-8' },
    ]);

    await run({
      method: 'POST',
      route: { path: '/api/v1/external/end-users/by-ids' },
      params: {},
      body: { ids: ['user-7', 'user-8', 'kyb-person'] },
    });

    expect(prismaService.workflowRuntimeData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ endUserId: { in: ['user-7', 'user-8', 'kyb-person'] } }),
      }),
    );
    expect(auditService.record).toHaveBeenCalledWith([
      expect.objectContaining({ verificationId: 'case-1', detail: { endUserId: 'user-7' } }),
      expect.objectContaining({ verificationId: 'case-2', detail: { endUserId: 'user-8' } }),
    ]);
  });

  it('refuses to read more people at once than it records', async () => {
    const { auditService, run, handled } = setup();
    const ids = Array.from({ length: 201 }, (_, index) => `user-${index}`);

    await expect(
      run({
        method: 'POST',
        route: { path: '/api/v1/external/end-users/by-ids' },
        params: {},
        body: { ids },
      }),
    ).rejects.toThrow('At most 200');
    expect(auditService.record).not.toHaveBeenCalled();
    expect(handled).not.toHaveBeenCalled();
  });

  it("records a verified person's record seen in a case of another workflow", async () => {
    const { auditService, prismaService, run } = setup();

    prismaService.workflowRuntimeData.findFirst.mockResolvedValue({
      id: 'kyb-1',
      projectId: 'project-1',
      endUserId: 'user-7',
      workflowDefinition: { name: 'kyb' },
    });

    await run({ route: { path: '/api/v1/internal/workflows/:id' }, params: { id: 'kyb-1' } });

    expect(prismaService.workflowRuntimeData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ endUserId: { in: ['user-7'] } }),
      }),
    );
    expect(auditService.record).toHaveBeenCalledWith([
      expect.objectContaining({
        verificationId: 'case-1',
        action: 'verification.person_viewed',
        detail: { endUserId: 'user-7', viaCaseId: 'kyb-1' },
      }),
    ]);
  });

  it("records a reviewer's change to a document, which is answered with the whole case", async () => {
    const { auditService, run } = setup();

    await run({
      method: 'PATCH',
      route: { path: '/api/v1/internal/workflows/:id/decision/:documentId' },
      params: { id: 'case-1', documentId: 'passport~passport' },
    });

    expect(auditService.record).toHaveBeenCalledWith([
      expect.objectContaining({ verificationId: 'case-1', action: 'verification.viewed' }),
    ]);
  });

  it('records a photo kept under the person, as older uploads left it', async () => {
    const { prismaService, run } = setup();

    prismaService.file.findFirst.mockResolvedValue({ userId: 'user-7', documentFiles: [] });

    await run({
      route: { path: '/api/v1/internal/storage/content/:id' },
      params: { id: 'file-9' },
    });

    expect(prismaService.workflowRuntimeData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([{ endUserId: 'user-7' }]),
        }),
      }),
    );
  });

  it('records nothing for what is not a verification', async () => {
    const { auditService, run, handled } = setup({ verification: null });

    await run({ route: { path: '/api/v1/internal/workflows/:id' }, params: { id: 'kyb-1' } });

    expect(auditService.record).not.toHaveBeenCalled();
    expect(handled).toHaveBeenCalled();
  });

  it('records nothing for other routes, other methods or callers who are not reviewers', async () => {
    const { auditService, prismaService, run } = setup();

    await run({ route: { path: '/api/v1/internal/workflows' }, params: {} });
    // The people route read with GET, or a POST without ids.
    await run({ route: { path: '/api/v1/external/end-users/by-ids' }, params: {} });
    await run({
      method: 'POST',
      route: { path: '/api/v1/external/end-users/by-ids' },
      params: {},
      body: { ids: 'user-7' },
    });
    await run({
      method: 'PATCH',
      route: { path: '/api/v1/internal/workflows/:id' },
      params: { id: 'case-1' },
    });
    await run({
      user: undefined,
      route: { path: '/api/v1/internal/workflows/:id' },
      params: { id: 'case-1' },
    });

    expect(prismaService.workflowRuntimeData.findMany).not.toHaveBeenCalled();
    expect(prismaService.workflowRuntimeData.findFirst).not.toHaveBeenCalled();
    expect(auditService.record).not.toHaveBeenCalled();
  });

  it('does not serve a view that cannot be recorded', async () => {
    const { auditService, run, handled } = setup();

    auditService.record.mockRejectedValue(new Error('database gone'));

    await expect(
      run({ route: { path: '/api/v1/internal/workflows/:id' }, params: { id: 'case-1' } }),
    ).rejects.toThrow('database gone');
    expect(handled).not.toHaveBeenCalled();
  });
});
