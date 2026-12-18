import { createHmac } from 'node:crypto';

import {
  getRetakes,
  getRetryDelayMs,
  getStatusChange,
  recordStatusChange,
  sign,
  toPayload,
} from './verification-notification';

const document = (category: string, decision?: Record<string, unknown>) => ({
  id: `${category}~${category}`,
  category,
  type: category,
  pages: [],
  ...(decision && { decision }),
});

describe('getStatusChange', () => {
  it.each([
    ['awaiting_capture', 'automatic_checks', 'submitted'],
    ['revision', 'automatic_checks', 'submitted'],
    ['manual_review', 'approved', 'approved'],
    ['manual_review', 'rejected', 'rejected'],
    ['manual_review', 'revision', 'resubmission_requested'],
  ])('reports %s -> %s as %s', (from, to, status) => {
    expect(getStatusChange(from, to)).toBe(status);
  });

  it.each([
    ['automatic_checks', 'manual_review'],
    ['manual_review', 'manual_review'],
    [null, 'awaiting_capture'],
    [undefined, 'manual_review'],
    ['manual_review', undefined],
    ['revision', 'awaiting_capture'],
  ])('reports nothing for %s -> %s', (from, to) => {
    expect(getStatusChange(from, to)).toBeNull();
  });
});

describe('getRetakes', () => {
  it('lists the documents a reviewer sent back, with the reason', () => {
    const context = {
      documents: [
        document('passport', { status: 'revision', revisionReason: 'Blurry image - too dark' }),
        document('id_card', { status: 'approved' }),
        document('voter_id'),
      ],
    };

    expect(getRetakes(context)).toEqual([
      { document: 'passport', reason: 'Blurry image - too dark' },
    ]);
  });

  it('keeps a reason to one short line', () => {
    const [retake] = getRetakes({
      documents: [
        document('passport', {
          status: 'revision',
          revisionReason: ` a\r\nb\u0000c ${'x'.repeat(400)}`,
        }),
      ],
    });

    expect(retake?.reason).toMatch(/^a b c x+$/);
    expect(retake?.reason).toHaveLength(300);
  });

  it('takes out the characters that turn the direction of the text round', () => {
    const [retake] = getRetakes({
      documents: [
        document('passport', {
          status: 'revision',
          revisionReason: 'photo\u202eredaer\u202c\u2066ok\u2069\u200fend',
        }),
      ],
    });

    expect(retake?.reason).toBe('photo redaer ok end');
  });

  it('keeps a reason to 300 characters', () => {
    const [retake] = getRetakes({
      documents: [document('passport', { status: 'revision', revisionReason: 'y'.repeat(400) })],
    });

    expect(retake?.reason).toHaveLength(300);
  });

  it('gives no reason when there is none or it is not a text', () => {
    expect(
      getRetakes({
        documents: [
          document('passport', { status: 'revision' }),
          document('id_card', { status: 'revision', revisionReason: { text: 'x' } }),
          document('voter_id', { status: 'revision', revisionReason: '   ' }),
        ],
      }),
    ).toEqual([
      { document: 'passport', reason: null },
      { document: 'id_card', reason: null },
      { document: 'voter_id', reason: null },
    ]);
  });

  it('takes anything that is not a case context as nothing to retake', () => {
    expect(getRetakes(null)).toEqual([]);
    expect(getRetakes({ documents: 'x' })).toEqual([]);
  });
});

describe('recordStatusChange', () => {
  const setup = () => {
    const create = jest.fn().mockResolvedValue({});

    return { create, transaction: { verificationNotification: { create } } as never };
  };

  it('records a change of status for the case', async () => {
    const { create, transaction } = setup();

    await recordStatusChange(transaction, {
      verificationId: 'case-1',
      projectId: 'project-1',
      fromState: 'manual_review',
      toState: 'approved',
      context: { documents: [document('passport', { status: 'approved' })] },
    });

    expect(create).toHaveBeenCalledTimes(1);

    const { data } = create.mock.calls[0][0];

    expect(data).toMatchObject({
      workflowRuntimeDataId: 'case-1',
      projectId: 'project-1',
      status: 'approved',
      details: undefined,
    });
    expect(data.createdAt).toBeInstanceOf(Date);
    expect(data.nextAttemptAt).toEqual(data.createdAt);
  });

  it('records what to photograph again with a request for new photos', async () => {
    const { create, transaction } = setup();

    await recordStatusChange(transaction, {
      verificationId: 'case-1',
      projectId: 'project-1',
      fromState: 'manual_review',
      toState: 'revision',
      context: {
        documents: [document('passport', { status: 'revision', revisionReason: 'Blurry image' })],
      },
    });

    expect(create.mock.calls[0][0].data).toMatchObject({
      status: 'resubmission_requested',
      details: { retake: [{ document: 'passport', reason: 'Blurry image' }] },
    });
  });

  it('records nothing when the status stays the same', async () => {
    const { create, transaction } = setup();

    await recordStatusChange(transaction, {
      verificationId: 'case-1',
      projectId: 'project-1',
      fromState: 'automatic_checks',
      toState: 'manual_review',
      context: {},
    });

    expect(create).not.toHaveBeenCalled();
  });
});

describe('toPayload', () => {
  const notification = {
    id: 'notification-1',
    workflowRuntimeDataId: 'case-1',
    status: 'approved',
    details: null,
    createdAt: new Date('2026-12-11T10:00:00.000Z'),
  };

  it('holds the verification, the person as the product knows them, and the status', () => {
    expect(toPayload(notification, 'user-42')).toEqual({
      id: 'notification-1',
      type: 'verification.status_changed',
      createdAt: '2026-12-11T10:00:00.000Z',
      verification: { id: 'case-1', userId: 'user-42', status: 'approved' },
    });
  });

  it('writes a retake out as the document and the reason, in that order, and nothing else', () => {
    const details = {
      retake: [
        { reason: 'Blurry image', document: 'passport', note: 'internal' },
        'x',
        { reason: 7 },
      ],
    };
    const { verification } = toPayload(
      { ...notification, status: 'resubmission_requested', details },
      'user-42',
    );

    expect(JSON.stringify(verification.retake)).toBe(
      '[{"document":"passport","reason":"Blurry image"},{"document":"document","reason":null}]',
    );
  });

  it('adds what to photograph again', () => {
    const retake = [{ document: 'passport', reason: 'Blurry image' }];

    expect(
      toPayload(
        { ...notification, status: 'resubmission_requested', details: { retake } },
        'user-42',
      ).verification,
    ).toEqual({ id: 'case-1', userId: 'user-42', status: 'resubmission_requested', retake });
  });
});

describe('sign', () => {
  it('signs the time and the body with the secret', () => {
    const time = new Date('2026-12-11T10:00:00.900Z');
    const seconds = Math.floor(time.getTime() / 1000);
    const expected = createHmac('sha256', 'a-secret').update(`${seconds}.{"a":1}`).digest('hex');

    expect(sign('a-secret', '{"a":1}', time)).toBe(`t=${seconds},v1=${expected}`);
  });

  it('gives another signature for another body, time or secret', () => {
    const time = new Date('2026-12-11T10:00:00.000Z');
    const signature = sign('a-secret', '{"a":1}', time);

    expect(sign('a-secret', '{"a":2}', time)).not.toBe(signature);
    expect(sign('b-secret', '{"a":1}', time)).not.toBe(signature);
    expect(sign('a-secret', '{"a":1}', new Date(time.getTime() + 1000))).not.toBe(signature);
  });
});

describe('getRetryDelayMs', () => {
  it('waits longer after each failed try and gives up after the eighth', () => {
    const delays = [1, 2, 3, 4, 5, 6, 7].map(getRetryDelayMs) as number[];

    expect(delays[0]).toBe(60 * 1000);
    expect([...delays].sort((first, second) => first - second)).toEqual(delays);
    expect(getRetryDelayMs(8)).toBeNull();
  });
});
