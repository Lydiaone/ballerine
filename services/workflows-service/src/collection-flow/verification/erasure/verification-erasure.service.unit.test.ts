import { readDays, VerificationErasureService } from './verification-erasure.service';

describe('readDays', () => {
  const NAME = 'KYC_TEST_DAYS';

  afterEach(() => {
    delete process.env[NAME];
  });

  it.each([
    [undefined, 30, { days: 30 }],
    ['', 30, { days: 30 }],
    ['7', 30, { days: 7 }],
    ['0', 30, { days: undefined }],
    ['off', 30, { days: undefined }],
    [undefined, undefined, { days: undefined }],
    ['-3', 30, { days: undefined, invalid: true }],
    ['2.5', 30, { days: undefined, invalid: true }],
    ['thirty', 30, { days: undefined, invalid: true }],
    ['99999', 30, { days: undefined, invalid: true }],
  ])('reads %p with default %p as %p', (value, fallback, expected) => {
    if (value !== undefined) process.env[NAME] = value;

    expect(readDays(NAME, fallback)).toEqual(expected);
  });
});

describe('VerificationErasureService.sweep', () => {
  const setup = () => {
    const prismaService = {
      workflowRuntimeData: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const service = new VerificationErasureService(
      prismaService as never,
      { record: jest.fn() } as never,
      logger as never,
    );

    return { service, prismaService, logger };
  };
  const now = new Date('2026-12-11T12:00:00Z');
  const daysBefore = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

  afterEach(() => {
    delete process.env.KYC_DELETE_UNFINISHED_AFTER_DAYS;
    delete process.env.KYC_DELETE_DECIDED_AFTER_DAYS;
  });

  it('looks for unfinished verifications after 30 days, and keeps decided ones', async () => {
    const { service, prismaService } = setup();

    await service.sweep(now);

    const [{ where }] = prismaService.workflowRuntimeData.findMany.mock.calls[0];

    expect(where.workflowDefinition).toEqual({ name: 'kyc_link' });
    expect(where.OR).toEqual([
      {
        state: { in: ['awaiting_capture', 'revision'] },
        updatedAt: { lt: daysBefore(30) },
        WorkflowRuntimeDataToken: { none: { createdAt: { gte: daysBefore(30) } } },
      },
    ]);
  });

  it('also looks for decided ones when their period is set', async () => {
    process.env.KYC_DELETE_DECIDED_AFTER_DAYS = '1825';

    const { service, prismaService } = setup();

    await service.sweep(now);

    const [{ where }] = prismaService.workflowRuntimeData.findMany.mock.calls[0];

    expect(where.OR[1]).toEqual({
      state: { in: ['approved', 'rejected'] },
      updatedAt: { lt: daysBefore(1825) },
    });
  });

  it('deletes nothing when both rules are off or set wrong', async () => {
    process.env.KYC_DELETE_UNFINISHED_AFTER_DAYS = 'soon';

    const { service, prismaService } = setup();

    await service.sweep(now);

    expect(prismaService.workflowRuntimeData.findMany).not.toHaveBeenCalled();
  });

  it('passes over verifications it cannot delete, so that they do not hold up the rest', async () => {
    const { service, prismaService } = setup();
    const due = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `case-${from + index}`,
        projectId: 'project-1',
        endUserId: null,
      }));
    const erase = jest
      .spyOn(service as never as { erase: (ids: string[]) => Promise<void> }, 'erase')
      .mockImplementation(async ([id]) => {
        if (Number((id as string).split('-')[1]) < 20) throw new Error('no bucket configured');
      });

    prismaService.workflowRuntimeData.findMany
      .mockResolvedValueOnce(due(0, 20))
      .mockResolvedValueOnce(due(20, 3));

    await service.sweep(now);

    const calls = prismaService.workflowRuntimeData.findMany.mock.calls;

    expect(calls).toHaveLength(2);
    expect(calls[1][0].where.id).toEqual({ notIn: due(0, 20).map(({ id }) => id) });
    expect(erase).toHaveBeenCalledTimes(23);
    expect(erase.mock.calls.slice(20).map(([ids]) => ids)).toEqual([
      ['case-20'],
      ['case-21'],
      ['case-22'],
    ]);
  });

  it('stops after a number of batches and leaves the rest for the next sweep', async () => {
    const { service, prismaService } = setup();
    let next = 0;

    jest
      .spyOn(service as never as { erase: () => Promise<void> }, 'erase')
      .mockResolvedValue(undefined);
    prismaService.workflowRuntimeData.findMany.mockImplementation(async () =>
      Array.from({ length: 20 }, () => ({ id: `case-${next++}`, projectId: 'p', endUserId: null })),
    );

    await service.sweep(now);

    expect(prismaService.workflowRuntimeData.findMany).toHaveBeenCalledTimes(10);
  });

  it('never throws', async () => {
    const { service, prismaService, logger } = setup();

    prismaService.workflowRuntimeData.findMany.mockRejectedValue(new Error('database gone'));

    await expect(service.sweep(now)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
