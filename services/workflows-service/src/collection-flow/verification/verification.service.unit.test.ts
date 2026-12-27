import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import { TooManyDetailsReadsException } from './details-read-limit';
import { VerificationService } from './verification.service';

const PROJECT_ID = 'project-1';
const CASE_ID = 'case-1';
const TOKEN = '0b7a6f0e-3a55-4d3e-9a51-1f0a8c2d4e6f';
const HOUR = 60 * 60 * 1000;

const completeDocuments = [
  {
    pages: [
      { ballerineFileId: 'file-1', metadata: { side: 'front' } },
      { ballerineFileId: 'file-2', metadata: { side: 'selfie' } },
    ],
  },
];

const setup = () => {
  const transaction = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    endUser: {
      findFirst: jest.fn().mockResolvedValue({ id: 'end-user-1' }),
      create: jest.fn().mockResolvedValue({ id: 'end-user-new' }),
      update: jest.fn().mockResolvedValue({}),
    },
    workflowRuntimeData: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    workflowRuntimeDataToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const prismaService = {
    ...transaction,
    $transaction: jest.fn((run: (client: typeof transaction) => unknown) => run(transaction)),
  };
  const workflowService = {
    createOrUpdateWorkflowRuntime: jest
      .fn()
      .mockResolvedValue([
        { workflowRuntimeData: { id: CASE_ID, state: 'awaiting_capture', context: {} } },
      ]),
    event: jest.fn().mockResolvedValue({}),
  };
  const workflowTokenService = { create: jest.fn().mockResolvedValue({ token: TOKEN }) };
  const workflowDefinitionRepository = {
    findByLatestVersion: jest.fn().mockResolvedValue({
      id: 'kyc-link',
      definition: { states: { awaiting_capture: { tags: ['collection_flow'] } } },
    }),
  };
  const workflowRuntimeDataRepository = {
    findByIdAndLock: jest.fn(),
    updateStateById: jest.fn().mockResolvedValue({}),
  };
  const customerService = { getByProjectId: jest.fn().mockResolvedValue({ id: 'customer-1' }) };
  const checksService = { start: jest.fn() };
  const auditService = {
    record: jest.fn().mockResolvedValue(undefined),
    findTimes: jest.fn().mockResolvedValue([]),
  };
  const service = new VerificationService(
    prismaService as never,
    workflowService as never,
    workflowTokenService as never,
    workflowDefinitionRepository as never,
    workflowRuntimeDataRepository as never,
    customerService as never,
    checksService as never,
    auditService as never,
  );

  return {
    service,
    transaction,
    workflowService,
    workflowTokenService,
    workflowDefinitionRepository,
    workflowRuntimeDataRepository,
    checksService,
    auditService,
  };
};

const lockedCase = (state: string, context: unknown = {}) => ({
  id: CASE_ID,
  state,
  status: 'active',
  endUserId: 'end-user-1',
  context,
});

describe('VerificationService', () => {
  const originalAllowList = process.env.KYC_RETURN_URL_ALLOWLIST;

  beforeEach(() => {
    process.env.KYC_RETURN_URL_ALLOWLIST = 'https://app.example.com,myapp://';
  });

  afterAll(() => {
    process.env.KYC_RETURN_URL_ALLOWLIST = originalAllowList;
  });

  describe('create', () => {
    it('creates a case for a new person and returns its link', async () => {
      const context = setup();

      context.transaction.endUser.findFirst.mockResolvedValue(null);

      const verification = await context.service.create(
        { userId: 'user-1', firstName: 'Ada' },
        PROJECT_ID,
      );

      expect(verification).toMatchObject({
        created: true,
        id: CASE_ID,
        userId: 'user-1',
        status: 'pending',
      });
      expect(verification.link).toMatch(new RegExp(`/#t=${TOKEN}$`));
      expect(context.transaction.endUser.create).toHaveBeenCalledTimes(1);

      const [{ context: caseContext }] =
        context.workflowService.createOrUpdateWorkflowRuntime.mock.calls[0];

      const [, , update] = context.workflowRuntimeDataRepository.updateStateById.mock.calls[0];

      // Shown as the case's status in the back office from the start.
      expect(update.data.tags).toEqual(['collection_flow']);
      expect(update.data.context).toBeUndefined();

      // The case names the person's record, so the workflow creates no second one.
      expect(caseContext.entity).toMatchObject({
        id: 'user-1',
        ballerineEntityId: 'end-user-new',
        data: { firstName: 'Ada' },
      });
    });

    it('makes the link valid for the time asked for', async () => {
      const context = setup();
      const before = Date.now();

      const { linkExpiresAt } = await context.service.create(
        { userId: 'user-1', linkTtlMinutes: 30 },
        PROJECT_ID,
      );

      expect(linkExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * 60 * 1000);
      expect(linkExpiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30 * 60 * 1000);
    });

    it('returns the open verification with a new link, and ends the earlier link', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture'),
      );

      const verification = await context.service.create({ userId: 'user-1' }, PROJECT_ID);

      expect(verification).toMatchObject({ created: false, id: CASE_ID, status: 'pending' });
      expect(context.workflowService.createOrUpdateWorkflowRuntime).not.toHaveBeenCalled();
      expect(context.transaction.workflowRuntimeDataToken.updateMany).toHaveBeenCalledWith({
        where: { workflowRuntimeDataId: CASE_ID, projectId: PROJECT_ID, deletedAt: null },
        data: { deletedAt: expect.any(Date) },
      });
    });

    it('keeps the name in an open verification as the product gives it now', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture', {
          entity: { id: 'user-1', data: { firstName: 'Ana', lastName: 'Erikson', email: 'a@b.c' } },
          documents: [],
        }),
      );

      await context.service.create({ userId: 'user-1', lastName: 'Eriksson' }, PROJECT_ID);

      const [, , update] = context.workflowRuntimeDataRepository.updateStateById.mock.calls[0];

      // The corrected part changes; what was not sent again stays.
      expect(update.data.context).toEqual({
        entity: {
          id: 'user-1',
          data: { firstName: 'Ana', lastName: 'Eriksson', email: 'a@b.c' },
        },
        documents: [],
      });
    });

    it('leaves an open verification as it is when nothing about it is sent', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture'),
      );

      await context.service.create({ userId: 'user-1' }, PROJECT_ID);

      expect(context.workflowRuntimeDataRepository.updateStateById).not.toHaveBeenCalled();
    });

    it('refuses while the person has a verification that waits for a decision', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('manual_review'),
      );

      await expect(context.service.create({ userId: 'user-1' }, PROJECT_ID)).rejects.toThrow(
        ConflictException,
      );
      // Running the workflow again for this person would replace the case under review.
      expect(context.workflowService.createOrUpdateWorkflowRuntime).not.toHaveBeenCalled();
      expect(context.workflowTokenService.create).not.toHaveBeenCalled();
    });

    it('stores an allowed return address with the case', async () => {
      const context = setup();

      await context.service.create(
        { userId: 'user-1', returnUrl: 'https://app.example.com/done' },
        PROJECT_ID,
      );

      const [, , update] = context.workflowRuntimeDataRepository.updateStateById.mock.calls[0];

      expect(update.data.context.metadata.returnUrl).toBe('https://app.example.com/done');
    });

    it('refuses a return address outside the allow-list before creating anything', async () => {
      const context = setup();

      await expect(
        context.service.create(
          { userId: 'user-1', returnUrl: 'https://evil.example/done' },
          PROJECT_ID,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(context.transaction.endUser.create).not.toHaveBeenCalled();
      expect(context.workflowService.createOrUpdateWorkflowRuntime).not.toHaveBeenCalled();
    });
  });

  describe('createLink', () => {
    it('gives a new link while the verification waits for the person', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('revision'),
      );

      const result = await context.service.createLink(CASE_ID, undefined, PROJECT_ID);

      expect(result).toMatchObject({ id: CASE_ID, status: 'resubmission_requested' });
      expect(result.link).toContain(TOKEN);
    });

    it.each(['manual_review', 'approved', 'rejected'])(
      'gives no link for a verification in %s',
      async state => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });
        context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(lockedCase(state));

        await expect(context.service.createLink(CASE_ID, undefined, PROJECT_ID)).rejects.toThrow(
          ConflictException,
        );
        expect(context.workflowTokenService.create).not.toHaveBeenCalled();
      },
    );

    it('does not know a case of another workflow or project', async () => {
      const context = setup();

      await expect(context.service.createLink(CASE_ID, undefined, PROJECT_ID)).rejects.toThrow(
        'Verification not found',
      );
    });
  });

  describe('submit', () => {
    const tokenScope = {
      id: 'token-1',
      workflowRuntimeDataId: CASE_ID,
      projectId: PROJECT_ID,
    } as never;

    const setupSubmit = () => {
      const context = setup();

      // The link's case is a verification.
      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue({ id: CASE_ID });

      return context;
    };

    it('hands nothing in through a link to a case of another workflow', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(null);

      await expect(context.service.submit(tokenScope)).rejects.toThrow('Verification not found');
      expect(context.workflowService.event).not.toHaveBeenCalled();
      expect(context.transaction.workflowRuntimeDataToken.updateMany).not.toHaveBeenCalled();
      expect(context.checksService.start).not.toHaveBeenCalled();
    });

    it('moves the case on and ends every link to it', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture', {
          documents: completeDocuments,
          metadata: { returnUrl: 'https://app.example.com/done' },
        }),
      );

      await expect(context.service.submit(tokenScope)).resolves.toEqual({
        status: 'submitted',
        returnUrl: 'https://app.example.com/done',
      });
      expect(context.workflowService.event).toHaveBeenCalledWith(
        { id: CASE_ID, name: 'SUBMIT' },
        [PROJECT_ID],
        PROJECT_ID,
        context.transaction,
      );

      const [[presented], [others]] =
        context.transaction.workflowRuntimeDataToken.updateMany.mock.calls;

      // First the link that was presented, which has to be live at this moment.
      expect(presented.where).toEqual({
        id: 'token-1',
        workflowRuntimeDataId: CASE_ID,
        projectId: PROJECT_ID,
        deletedAt: null,
        expiresAt: { gt: expect.any(Date) },
      });
      expect(presented.data.usedAt).toBeInstanceOf(Date);
      expect(presented.data.deletedAt).toEqual(presented.data.usedAt);
      // Then any other link to the case.
      expect(others.where).toEqual({
        workflowRuntimeDataId: CASE_ID,
        projectId: PROJECT_ID,
        deletedAt: null,
      });
      expect(others.data).toEqual(presented.data);
      expect(context.checksService.start).toHaveBeenCalledWith(CASE_ID, PROJECT_ID);
    });

    it('refuses a link that stopped working while the request was waiting', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture', { documents: completeDocuments }),
      );
      context.transaction.workflowRuntimeDataToken.updateMany.mockResolvedValue({ count: 0 });

      await expect(context.service.submit(tokenScope)).rejects.toThrow(UnauthorizedException);
      expect(context.workflowService.event).not.toHaveBeenCalled();
      expect(context.checksService.start).not.toHaveBeenCalled();
    });

    it('does not pass on a stored return address that is outside the allow-list', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture', {
          documents: completeDocuments,
          metadata: { returnUrl: 'https://evil.example/done' },
        }),
      );

      await expect(context.service.submit(tokenScope)).resolves.toEqual({
        status: 'submitted',
        returnUrl: null,
      });
    });

    it('refuses while a document the reviewer sent back still shows the old photo', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('revision', {
          documents: [
            { ...completeDocuments[0], decision: { status: 'approved' } },
            { pages: [{ ballerineFileId: 'file-3' }], decision: { status: 'revision' } },
          ],
        }),
      );

      await expect(context.service.submit(tokenScope)).rejects.toThrow(BadRequestException);
      expect(context.workflowService.event).not.toHaveBeenCalled();
    });

    it('takes a case in revision once the document was sent again', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('revision', {
          documents: [
            { ...completeDocuments[0], decision: { status: 'approved' } },
            { pages: [{ ballerineFileId: 'file-4' }] },
          ],
        }),
      );

      await expect(context.service.submit(tokenScope)).resolves.toMatchObject({
        status: 'submitted',
      });
    });

    it.each(['automatic_checks', 'manual_review', 'approved', 'rejected'])(
      'refuses a case that is in %s',
      async state => {
        const context = setupSubmit();

        context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
          lockedCase(state, { documents: completeDocuments }),
        );

        await expect(context.service.submit(tokenScope)).rejects.toThrow(ConflictException);
        expect(context.workflowService.event).not.toHaveBeenCalled();
      },
    );

    it('refuses a case without a document photo and a selfie', async () => {
      const context = setupSubmit();

      context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
        lockedCase('awaiting_capture', { documents: [] }),
      );

      await expect(context.service.submit(tokenScope)).rejects.toThrow(BadRequestException);
      expect(context.workflowService.event).not.toHaveBeenCalled();
    });
  });

  it("uses the project's own definition of the workflow, not one shared between projects", async () => {
    const context = setup();

    context.workflowRuntimeDataRepository.findByIdAndLock.mockResolvedValue(
      lockedCase('awaiting_capture'),
    );
    await context.service.create({ userId: 'user-42' }, PROJECT_ID);

    expect(context.workflowDefinitionRepository.findByLatestVersion).toHaveBeenCalledWith(
      'kyc_link',
      [PROJECT_ID],
      { where: { projectId: PROJECT_ID } },
    );
  });

  describe('get', () => {
    const stored = (state: string, context: unknown = {}) => ({
      id: CASE_ID,
      state,
      context,
      createdAt: new Date('2026-12-11T10:00:00.000Z'),
      endUser: { correlationId: 'user-42' },
    });

    it('reports where a verification stands', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('manual_review'));

      await expect(context.service.get(CASE_ID, PROJECT_ID)).resolves.toEqual({
        id: CASE_ID,
        userId: 'user-42',
        status: 'submitted',
        createdAt: new Date('2026-12-11T10:00:00.000Z'),
        submittedAt: null,
        linkExpiresAt: null,
      });
    });

    it('says what to photograph again while new photos are asked for', async () => {
      const context = setup();
      const documents = [
        {
          id: 'passport~passport',
          category: 'passport',
          decision: { status: 'revision', revisionReason: 'Blurry image' },
          properties: { firstName: 'ANNA' },
        },
      ];

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
        stored('revision', { documents }),
      );

      const verification = await context.service.get(CASE_ID, PROJECT_ID);

      expect(verification).toMatchObject({
        status: 'resubmission_requested',
        retake: [{ document: 'passport', reason: 'Blurry image' }],
      });
      expect(JSON.stringify(verification)).not.toContain('ANNA');
    });

    it('does not know a case of another workflow or project', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(null);

      await expect(context.service.get(CASE_ID, PROJECT_ID)).rejects.toThrow(NotFoundException);
    });
  });

  describe('listForUser', () => {
    const stored = (id: string, state: string, createdAt: string, context: unknown = {}) => ({
      id,
      state,
      context,
      createdAt: new Date(createdAt),
      endUser: { correlationId: 'user-42', email: 'anna@example.com' },
    });

    it("gives each of the user's verifications as a status request does, in the order found", async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findMany.mockResolvedValue([
        stored('case-2', 'awaiting_capture', '2026-12-20T10:00:00.000Z'),
        stored('case-1', 'approved', '2026-07-01T09:00:00.000Z', {
          documents: [{ properties: { firstName: 'ANNA' } }],
          metadata: { importedFrom: { provider: 'shufti', reference: 'ref-1' } },
        }),
      ]);

      const verifications = await context.service.listForUser('user-42', PROJECT_ID);

      expect(verifications).toEqual([
        {
          id: 'case-2',
          userId: 'user-42',
          status: 'pending',
          createdAt: new Date('2026-12-20T10:00:00.000Z'),
          submittedAt: null,
          linkExpiresAt: null,
        },
        {
          id: 'case-1',
          userId: 'user-42',
          status: 'approved',
          createdAt: new Date('2026-07-01T09:00:00.000Z'),
          submittedAt: null,
          linkExpiresAt: null,
        },
      ]);
      expect(JSON.stringify(verifications)).not.toContain('ANNA');
      expect(JSON.stringify(verifications)).not.toContain('anna@example.com');
    });

    it('says what to photograph again for one that waits for new photos', async () => {
      const context = setup();
      const documents = [
        {
          id: 'passport~passport',
          category: 'passport',
          decision: { status: 'revision', revisionReason: 'Blurry image' },
        },
      ];

      context.transaction.workflowRuntimeData.findMany.mockResolvedValue([
        stored('case-3', 'revision', '2026-12-21T10:00:00.000Z', { documents }),
      ]);

      await expect(context.service.listForUser('user-42', PROJECT_ID)).resolves.toMatchObject([
        {
          id: 'case-3',
          status: 'resubmission_requested',
          retake: [{ document: 'passport', reason: 'Blurry image' }],
        },
      ]);
    });

    it('looks for the newest verifications of that user, in the project of the key only', async () => {
      const context = setup();

      await context.service.listForUser('user-42', PROJECT_ID);

      expect(context.transaction.workflowRuntimeData.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            projectId: PROJECT_ID,
            endUser: { correlationId: 'user-42', projectId: PROJECT_ID },
            workflowDefinition: { name: 'kyc_link' },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 50,
        }),
      );
    });

    it('gives an empty list for a user without a verification, and records nothing', async () => {
      const context = setup();

      await expect(context.service.listForUser('nobody', PROJECT_ID)).resolves.toEqual([]);
      expect(context.auditService.record).not.toHaveBeenCalled();
    });

    it('looks nowhere without a project', async () => {
      const context = setup();

      await expect(context.service.listForUser('user-42', '' as never)).resolves.toEqual([]);
      expect(context.transaction.workflowRuntimeData.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getDetails', () => {
    const stored = (state: string, context: unknown = {}) => ({
      id: CASE_ID,
      state,
      context,
      createdAt: new Date('2026-12-11T10:00:00.000Z'),
      endUser: { correlationId: 'user-42', email: 'anna@example.com' },
    });
    const documents = [
      {
        id: 'passport~passport',
        category: 'passport',
        decision: { status: 'approved' },
        pages: [{ ballerineFileId: 'file-1', metadata: { side: 'front' } }],
        properties: { firstName: 'ANNA', lastName: 'ERIKSSON', dateOfBirth: '1974-08-12' },
      },
    ];

    it('gives where the verification stands with what it holds about the person', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
        stored('approved', { documents }),
      );

      await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).resolves.toMatchObject({
        id: CASE_ID,
        userId: 'user-42',
        status: 'approved',
        email: 'anna@example.com',
        consent: null,
        automaticDecision: null,
        documents: [
          {
            type: 'passport',
            firstName: 'ANNA',
            lastName: 'ERIKSSON',
            dateOfBirth: '1974-08-12',
            decision: { status: 'approved', reason: null },
          },
        ],
      });
    });

    it('records that the product read it', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
      await context.service.getDetails(CASE_ID, PROJECT_ID);

      expect(context.auditService.record).toHaveBeenCalledWith([
        {
          projectId: PROJECT_ID,
          verificationId: CASE_ID,
          action: 'verification.details_read',
          actor: { type: 'product' },
        },
      ]);
    });

    it('names the API key that read it', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
      await context.service.getDetails(CASE_ID, PROJECT_ID, { type: 'product', id: 'key-1' });

      expect(context.auditService.record).toHaveBeenCalledWith([
        expect.objectContaining({ actor: { type: 'product', id: 'key-1' } }),
      ]);
    });

    describe('read too often', () => {
      const NOW = new Date('2026-12-23T12:00:00.000Z');
      const reads = (count: number, oldestMinutesAgo: number) =>
        Array.from(
          { length: count },
          (_unused, index) =>
            new Date(NOW.getTime() - ((index + 1) * oldestMinutesAgo * 60_000) / count),
        );

      beforeEach(() => {
        jest.useFakeTimers().setSystemTime(NOW);
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('counts the reads of this verification in the last hour', async () => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
        await context.service.getDetails(CASE_ID, PROJECT_ID);

        expect(context.auditService.findTimes).toHaveBeenCalledWith({
          projectId: PROJECT_ID,
          verificationId: CASE_ID,
          action: 'verification.details_read',
          since: new Date('2026-12-23T11:00:00.000Z'),
          take: 60,
        });
      });

      it('still gives the sixtieth read within an hour', async () => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
        context.auditService.findTimes.mockResolvedValue(reads(59, 30));

        await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).resolves.toMatchObject({
          id: CASE_ID,
        });
        expect(context.auditService.record).toHaveBeenCalledTimes(1);
      });

      it('refuses the next one, says when to come back, and records nothing', async () => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
          stored('approved', { documents }),
        );
        // The oldest of the sixty was 45 minutes ago: it leaves the hour in 15 minutes.
        context.auditService.findTimes.mockResolvedValue(reads(60, 45));

        const refusal = await context.service.getDetails(CASE_ID, PROJECT_ID).catch(error => error);

        expect(refusal).toBeInstanceOf(TooManyDetailsReadsException);
        expect(refusal.getStatus()).toBe(429);
        expect(refusal.retryAfterSeconds).toBe(15 * 60);
        expect(JSON.stringify(refusal.getResponse())).not.toContain('ERIKSSON');
        expect(context.auditService.record).not.toHaveBeenCalled();
      });

      it('does not count for a verification the key cannot see', async () => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(null);

        await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).rejects.toThrow(
          NotFoundException,
        );
        expect(context.auditService.findTimes).not.toHaveBeenCalled();
      });

      it('gives nothing out when the reads cannot be counted', async () => {
        const context = setup();

        context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
        context.auditService.findTimes.mockRejectedValue(new Error('no database'));

        await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).rejects.toThrow(
          'no database',
        );
        expect(context.auditService.record).not.toHaveBeenCalled();
      });
    });

    it('gives nothing out when the read cannot be recorded', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
        stored('approved', { documents }),
      );
      context.auditService.record.mockRejectedValue(new Error('no database'));

      await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).rejects.toThrow('no database');
    });

    it('does not know a case of another workflow or project, and records nothing', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(null);

      await expect(context.service.getDetails(CASE_ID, PROJECT_ID)).rejects.toThrow(
        NotFoundException,
      );
      expect(context.auditService.record).not.toHaveBeenCalled();
    });

    it('looks in the project of the key only, and at verifications only', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(stored('approved'));
      await context.service.getDetails(CASE_ID, PROJECT_ID);

      expect(context.transaction.workflowRuntimeData.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: CASE_ID, projectId: PROJECT_ID, workflowDefinition: { name: 'kyc_link' } },
        }),
      );
    });

    it.each([undefined, null, ''])('finds nothing for a key without a project (%p)', async none => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
        stored('approved', { documents }),
      );

      await expect(context.service.getDetails(CASE_ID, none as never)).rejects.toThrow(
        NotFoundException,
      );
      await expect(context.service.get(CASE_ID, none as never)).rejects.toThrow(NotFoundException);
      expect(context.transaction.workflowRuntimeData.findFirst).not.toHaveBeenCalled();
      expect(context.auditService.record).not.toHaveBeenCalled();
    });

    it('leaves the status request without the data about the person', async () => {
      const context = setup();

      context.transaction.workflowRuntimeData.findFirst.mockResolvedValue(
        stored('approved', { documents }),
      );

      const verification = JSON.stringify(await context.service.get(CASE_ID, PROJECT_ID));

      expect(verification).not.toContain('ERIKSSON');
      expect(verification).not.toContain('anna@example.com');
      expect(context.auditService.record).not.toHaveBeenCalled();
    });
  });

  describe('getLinkState', () => {
    const link = (overrides: Record<string, unknown> = {}) => ({
      deletedAt: null,
      usedAt: null,
      expiresAt: new Date(Date.now() + HOUR),
      endUserId: 'end-user-1',
      projectId: PROJECT_ID,
      workflowRuntimeData: {
        projectId: PROJECT_ID,
        context: { metadata: { returnUrl: 'myapp://done' } },
      },
      ...overrides,
    });

    it('reports a link that can be used', async () => {
      const context = setup();

      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(link());

      await expect(context.service.getLinkState(TOKEN)).resolves.toEqual({
        state: 'open',
        returnUrl: 'myapp://done',
        consent: false,
      });
    });

    it('says whether the person agreed already, and where the privacy notice is', async () => {
      const context = setup();

      process.env.KYC_PRIVACY_NOTICE_URL = 'https://app.example.com/privacy';
      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(
        link({
          workflowRuntimeData: {
            projectId: PROJECT_ID,
            context: {
              metadata: { consent: { givenAt: new Date().toISOString(), version: '2026-12-11' } },
            },
          },
        }),
      );

      try {
        await expect(context.service.getLinkState(TOKEN)).resolves.toMatchObject({
          state: 'open',
          consent: true,
          consentVersion: '2026-12-11',
          privacyNoticeUrl: 'https://app.example.com/privacy',
        });
      } finally {
        delete process.env.KYC_PRIVACY_NOTICE_URL;
      }
    });

    it.each(['http://app.example.com/privacy', 'javascript:alert(1)', 'not an address'])(
      'gives no privacy notice address other than an https one: %s',
      async address => {
        const context = setup();

        process.env.KYC_PRIVACY_NOTICE_URL = address;
        context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(link());

        try {
          await expect(context.service.getLinkState(TOKEN)).resolves.not.toHaveProperty(
            'privacyNoticeUrl',
          );
        } finally {
          delete process.env.KYC_PRIVACY_NOTICE_URL;
        }
      },
    );

    it('reports a link that was used to hand in the verification', async () => {
      const context = setup();
      const usedAt = new Date();

      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(
        link({ usedAt, deletedAt: usedAt }),
      );

      await expect(context.service.getLinkState(TOKEN)).resolves.toEqual({
        state: 'submitted',
        returnUrl: 'myapp://done',
      });
    });

    it('says what to photograph again after a reviewer asked for new photos', async () => {
      const context = setup();
      const documents = [
        {
          id: 'passport~passport',
          category: 'passport',
          decision: { status: 'revision', revisionReason: 'Blurry image' },
        },
      ];

      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(
        link({
          workflowRuntimeData: { projectId: PROJECT_ID, state: 'revision', context: { documents } },
        }),
      );

      await expect(context.service.getLinkState(TOKEN)).resolves.toEqual({
        state: 'open',
        returnUrl: null,
        retake: [{ document: 'passport', reason: 'Blurry image' }],
        consent: false,
      });
    });

    it('leaves out a return address that is no longer on the allow-list', async () => {
      const context = setup();

      process.env.KYC_RETURN_URL_ALLOWLIST = 'https://app.example.com';
      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(link());

      await expect(context.service.getLinkState(TOKEN)).resolves.toEqual({
        state: 'open',
        returnUrl: null,
        consent: false,
      });
    });

    it('says a link is expired', async () => {
      const context = setup();

      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(
        link({ expiresAt: new Date(Date.now() - HOUR) }),
      );

      await expect(context.service.getLinkState(TOKEN)).rejects.toThrow('Token has expired');
    });

    it.each([
      ['a link a newer one replaced', link({ deletedAt: new Date() })],
      ['a token that belongs to no person', link({ endUserId: null })],
      ['a token filed under another project than its case', link({ projectId: 'project-2' })],
      ['an unknown token', null],
    ])('does not know %s', async (_, stored) => {
      const context = setup();

      context.transaction.workflowRuntimeDataToken.findFirst.mockResolvedValue(stored);

      await expect(context.service.getLinkState(TOKEN)).rejects.toThrow(UnauthorizedException);
    });

    it.each([undefined, '', 'null', "' OR 1=1 --", 'not-a-token'])(
      'does not look up %p',
      async token => {
        const context = setup();

        await expect(context.service.getLinkState(token)).rejects.toThrow(UnauthorizedException);
        expect(context.transaction.workflowRuntimeDataToken.findFirst).not.toHaveBeenCalled();
      },
    );
  });
});
