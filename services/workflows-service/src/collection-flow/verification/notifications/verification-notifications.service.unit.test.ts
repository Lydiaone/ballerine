import { createHmac } from 'node:crypto';

import { VerificationNotificationsService } from './verification-notifications.service';
import { DeliveryError, postJson } from './webhook-destination';

jest.mock('./webhook-destination', () => ({
  ...jest.requireActual('./webhook-destination'),
  postJson: jest.fn(),
}));

const postJsonMock = postJson as jest.MockedFunction<typeof postJson>;

const SECRET = 'a-secret-of-sufficient-length';
const ADDRESS = 'https://app.example.com/hooks/kyc';

interface IRow {
  id: string;
  workflowRuntimeDataId: string;
  projectId: string;
  status: string;
  details: unknown;
  state: string;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
}

const sentId = (body: string) => (JSON.parse(body) as { id: string }).id;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

const row = (overrides: Partial<IRow> = {}): IRow => ({
  id: 'notification-1',
  workflowRuntimeDataId: 'case-1',
  projectId: 'project-1',
  status: 'approved',
  details: null,
  state: 'pending',
  attempts: 0,
  nextAttemptAt: minutesAgo(1),
  lastError: null,
  deliveredAt: null,
  createdAt: minutesAgo(1),
  ...overrides,
});

const matches = (candidate: IRow, where: Record<string, any>) =>
  Object.entries(where).every(([field, expected]) => {
    const value = candidate[field as keyof IRow];

    if (expected && typeof expected === 'object' && !(expected instanceof Date)) {
      if ('lte' in expected) return (value as Date) <= expected.lte;

      if ('lt' in expected) return (value as Date) < expected.lt;
    }

    return expected instanceof Date
      ? (value as Date).getTime() === expected.getTime()
      : value === expected;
  });

const setup = (
  rows: IRow[],
  {
    customer = {
      subscriptions: [
        { type: 'webhook', url: 'https://other.example.com', events: ['workflow.completed'] },
        { type: 'webhook', url: ADDRESS, events: ['verification.status_changed'] },
      ],
      authenticationConfiguration: { verificationWebhookSecret: SECRET },
    },
    verification = { endUser: { correlationId: 'user-42' } },
  }: { customer?: unknown; verification?: unknown } = {},
) => {
  const verificationNotification = {
    findMany: jest.fn(async ({ where, take }: { where: Record<string, any>; take: number }) =>
      rows
        .filter(candidate => matches(candidate, where))
        .sort((first, second) => first.createdAt.getTime() - second.createdAt.getTime())
        .slice(0, take)
        .map(candidate => ({ ...candidate })),
    ),
    findFirst: jest.fn(
      async ({ where }: { where: Record<string, any> }) =>
        rows.find(candidate => matches(candidate, where)) ?? null,
    ),
    updateMany: jest.fn(
      async ({ where, data }: { where: Record<string, any>; data: Partial<IRow> }) => {
        const found = rows.filter(candidate => matches(candidate, where));

        found.forEach(candidate => Object.assign(candidate, data));

        return { count: found.length };
      },
    ),
    update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<IRow> }) =>
      Object.assign(rows.find(candidate => candidate.id === where.id) as IRow, data),
    ),
  };
  const prismaService = {
    verificationNotification,
    customer: { findFirst: jest.fn().mockResolvedValue(customer) },
    workflowRuntimeData: { findFirst: jest.fn().mockResolvedValue(verification) },
  };
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new VerificationNotificationsService(prismaService as never, logger as never);

  return { service, prismaService, logger };
};

describe('VerificationNotificationsService', () => {
  beforeEach(() => {
    postJsonMock.mockReset();
    postJsonMock.mockResolvedValue(200);
  });

  it('sends a due record to the subscribed address, signed, and marks it delivered', async () => {
    const rows = [row()];
    const { service, prismaService } = setup(rows);

    await service.deliverDue();

    expect(postJsonMock).toHaveBeenCalledTimes(1);

    const { url, body, headers, allowLocal } = postJsonMock.mock.calls[0]![0];

    expect(url.href).toBe(ADDRESS);
    expect(allowLocal).toBe(false);
    expect(JSON.parse(body)).toEqual({
      id: 'notification-1',
      type: 'verification.status_changed',
      createdAt: rows[0]!.createdAt.toISOString(),
      verification: { id: 'case-1', userId: 'user-42', status: 'approved' },
    });
    expect(headers['X-Verification-Event-Id']).toBe('notification-1');

    const [, seconds, signature] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      headers['X-Verification-Signature'] as string,
    ) as RegExpExecArray;

    expect(signature).toBe(createHmac('sha256', SECRET).update(`${seconds}.${body}`).digest('hex'));
    expect(Math.abs(Number(seconds) - Date.now() / 1000)).toBeLessThan(5);

    expect(rows[0]).toMatchObject({ state: 'delivered', attempts: 1, lastError: null });
    expect(rows[0]!.deliveredAt).toBeInstanceOf(Date);
    expect(prismaService.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { projects: { some: { id: 'project-1' } } } }),
    );
    expect(prismaService.workflowRuntimeData.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'case-1', projectId: 'project-1' } }),
    );
  });

  it('leaves records alone that are not due, delivered or given up', async () => {
    const rows = [
      row({ id: 'later', nextAttemptAt: new Date(Date.now() + 60 * 1000) }),
      row({ id: 'done', state: 'delivered', workflowRuntimeDataId: 'case-2' }),
      row({ id: 'failed', state: 'failed', workflowRuntimeDataId: 'case-3' }),
    ];
    const { service } = setup(rows);

    await service.deliverDue();

    expect(postJsonMock).not.toHaveBeenCalled();
  });

  it('marks a record skipped when the product has not subscribed', async () => {
    const rows = [row()];
    const { service } = setup(rows, {
      customer: {
        subscriptions: [
          { type: 'webhook', url: ADDRESS, events: ['workflow.completed'] },
          { type: 'email', url: ADDRESS, events: ['verification.status_changed'] },
        ],
        authenticationConfiguration: { verificationWebhookSecret: SECRET },
      },
    });

    await service.deliverDue();

    expect(postJsonMock).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ state: 'skipped', lastError: 'no-address', attempts: 0 });
  });

  it.each([
    [
      'no secret',
      {
        subscriptions: [{ type: 'webhook', url: ADDRESS, events: ['verification.status_changed'] }],
        authenticationConfiguration: {},
      },
      'no-secret',
    ],
    [
      "only the older webhooks' secret, which is sent out with them",
      {
        subscriptions: [{ type: 'webhook', url: ADDRESS, events: ['verification.status_changed'] }],
        authenticationConfiguration: { webhookSharedSecret: SECRET },
      },
      'no-secret',
    ],
    [
      'a short secret',
      {
        subscriptions: [{ type: 'webhook', url: ADDRESS, events: ['verification.status_changed'] }],
        authenticationConfiguration: { verificationWebhookSecret: 'short' },
      },
      'no-secret',
    ],
    [
      'a plain http address',
      {
        subscriptions: [
          {
            type: 'webhook',
            url: 'http://app.example.com/hook',
            events: ['verification.status_changed'],
          },
        ],
        authenticationConfiguration: { verificationWebhookSecret: SECRET },
      },
      'address-not-https',
    ],
    [
      'a private address',
      {
        subscriptions: [
          {
            type: 'webhook',
            url: 'https://169.254.169.254/',
            events: ['verification.status_changed'],
          },
        ],
        authenticationConfiguration: { verificationWebhookSecret: SECRET },
      },
      'private-address',
    ],
  ])('sends nothing with %s and tries again later', async (_name, customer, code) => {
    const rows = [row()];
    const { service, logger } = setup(rows, { customer });

    await service.deliverDue();

    expect(postJsonMock).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: code });
    expect(rows[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50 * 1000);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an error answer', () => Promise.resolve(500), 'http-500'],
    ['a redirect', () => Promise.resolve(302), 'http-302'],
    ['no answer in time', () => Promise.reject(new DeliveryError('timeout')), 'timeout'],
  ])('keeps a record for another try after %s', async (_name, answer, code) => {
    const rows = [row({ attempts: 2 })];
    const { service } = setup(rows);

    postJsonMock.mockImplementation(answer);

    await service.deliverDue();

    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 3, lastError: code });
    // The third pause is fifteen minutes.
    expect(rows[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60 * 1000);
    expect(rows[0]!.nextAttemptAt.getTime()).toBeLessThan(Date.now() + 16 * 60 * 1000);
  });

  it('gives a record up after the last try and says so in the log', async () => {
    const rows = [row({ attempts: 7 })];
    const { service, logger } = setup(rows);

    postJsonMock.mockResolvedValue(503);

    await service.deliverDue();

    expect(rows[0]).toMatchObject({ state: 'failed', attempts: 8, lastError: 'http-503' });
    expect(logger.error).toHaveBeenCalledWith(
      'A verification status message was given up',
      expect.objectContaining({ id: 'notification-1', reason: 'http-503' }),
    );

    await service.deliverDue();

    expect(postJsonMock).toHaveBeenCalledTimes(1);
  });

  it('holds a later change of a case back while an earlier one is still being tried', async () => {
    const rows = [
      row({
        id: 'first',
        createdAt: minutesAgo(10),
        nextAttemptAt: new Date(Date.now() + 60000),
        attempts: 1,
      }),
      row({ id: 'second', status: 'rejected', createdAt: minutesAgo(5) }),
      row({ id: 'other-case', workflowRuntimeDataId: 'case-2', createdAt: minutesAgo(4) }),
    ];
    const { service } = setup(rows);

    await service.deliverDue();

    expect(postJsonMock).toHaveBeenCalledTimes(1);
    expect(sentId(postJsonMock.mock.calls[0]![0].body)).toBe('other-case');
    expect(rows[1]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(rows[1]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('looks at a held-back change again only once the earlier one is due', async () => {
    const earlierDue = new Date(Date.now() + 60 * 60 * 1000);
    const rows = [
      row({ id: 'first', createdAt: minutesAgo(10), nextAttemptAt: earlierDue, attempts: 4 }),
      row({ id: 'second', status: 'rejected', createdAt: minutesAgo(5) }),
    ];
    const { service } = setup(rows);

    await service.deliverDue();

    expect(postJsonMock).not.toHaveBeenCalled();
    expect(rows[1]!.nextAttemptAt.getTime()).toBe(earlierDue.getTime());
  });

  it('sends the changes of a case in their order', async () => {
    const rows = [
      row({ id: 'second', status: 'approved', createdAt: minutesAgo(5) }),
      row({ id: 'first', status: 'submitted', createdAt: minutesAgo(10) }),
    ];
    const { service } = setup(rows);

    await service.deliverDue();

    expect(postJsonMock.mock.calls.map(([{ body }]) => sentId(body))).toEqual(['first', 'second']);
  });

  it('sends nothing for a record another instance took first', async () => {
    const rows = [row()];
    const { service, prismaService } = setup(rows);

    prismaService.verificationNotification.updateMany.mockResolvedValueOnce({ count: 0 });

    await service.deliverDue();

    expect(postJsonMock).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 0 });
  });

  it('keeps going with the next record when one fails unexpectedly', async () => {
    const rows = [
      row({ id: 'first', createdAt: minutesAgo(10) }),
      row({ id: 'second', workflowRuntimeDataId: 'case-2', createdAt: minutesAgo(5) }),
    ];
    const { service, logger } = setup(rows);

    postJsonMock.mockRejectedValueOnce(
      Object.assign(new Error('row values: user-42'), { name: 'SomeError' }),
    );

    await expect(service.deliverDue()).resolves.toBeUndefined();

    expect(rows[1]).toMatchObject({ state: 'delivered' });
    // Counted as a failed try, so that it is given up in the end like any other.
    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: 'internal' });
    expect(rows[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50 * 1000);
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('user-42');
  });

  it('counts a try whose delivery could not be written down', async () => {
    const rows = [row()];
    const { service, prismaService } = setup(rows);
    prismaService.verificationNotification.update.mockImplementationOnce(async () => {
      throw new Error('connection lost');
    });

    await service.deliverDue();

    expect(postJsonMock).toHaveBeenCalledTimes(1);
    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 1, lastError: 'internal' });
  });

  it('keeps the lease when not even the failed try can be written down', async () => {
    const rows = [row()];
    const { service, prismaService } = setup(rows);

    prismaService.verificationNotification.update.mockRejectedValue(new Error('database gone'));

    await expect(service.deliverDue()).resolves.toBeUndefined();

    expect(rows[0]).toMatchObject({ state: 'pending', attempts: 0 });
    expect(rows[0]!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60 * 1000);
  });

  it('does not run twice at the same time', async () => {
    const rows = [row()];
    const { service } = setup(rows);
    let release: (status: number) => void = () => undefined;

    postJsonMock.mockReturnValue(new Promise<number>(resolve => (release = resolve)));

    const first = service.deliverDue();
    const second = service.deliverDue();

    await second;
    release(200);
    await first;

    expect(postJsonMock).toHaveBeenCalledTimes(1);
  });
});
