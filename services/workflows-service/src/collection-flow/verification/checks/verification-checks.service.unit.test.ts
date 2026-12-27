import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { toVerificationDetails } from '../verification-details';
import { VerificationChecksService } from './verification-checks.service';
import {
  type IDocumentReading,
  type IFaceMatch,
  VerificationServiceError,
} from './verification-service.client';

// The merge the workflow applies to the DEEP_MERGE_CONTEXT event the service sends.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { deepMergeWithOptions } =
  require('@ballerine/workflow-core/dist/cjs/lib/utils/deep-merge-with-options') as {
    deepMergeWithOptions: (
      context: unknown,
      newContext: unknown,
      arrayMergeOption: string,
    ) => Record<string, any>;
  };

const PROJECT_ID = 'project-1';
const CASE_ID = 'case-1';

const reading: IDocumentReading = {
  identity: {
    source: 'mrz',
    surname: 'ERIKSSON',
    givenNames: 'ANNA MARIA',
    birthDate: '1974-08-12',
    sex: 'F',
    documentNumber: 'L898902C3',
    expiryDate: '2032-04-15',
    issuingCountry: 'UTO',
    nationality: 'UTO',
  },
  checks: [
    { name: 'mrz-check-digits', result: 'pass', detail: null },
    { name: 'not-expired', result: 'pass', detail: null },
  ],
  mrz: { found: true, valid: true },
  portrait: { faces: 1 },
};

const face: IFaceMatch = {
  decision: 'match',
  similarity: 0.71,
  issues: [],
  thresholds: { match: 0.5, review: 0.35, calibrated: true },
  model: 'test-model',
};

const page = (side: string, fileId = `file-${side}`) => ({
  ballerineFileId: fileId,
  metadata: { side },
});

const documents = () => [
  {
    id: 'passport~passport',
    properties: {},
    pages: [page('front'), page('selfie')],
  },
];

type TContext = Record<string, unknown>;

describe('VerificationChecksService', () => {
  let directory: string;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'checks-'));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const setup = async ({
    state = 'automatic_checks',
    context = { documents: documents() } as TContext,
    // What the case holds by the time the result is stored, if it changed meanwhile.
    contextWhenStored = context,
    inBucket = false,
    // The content of a stored file, when it is not simply named after the file.
    contents = {} as Record<string, string>,
  } = {}) => {
    const transaction = { endUser: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) } };
    const prismaService = {
      workflowRuntimeData: {
        findFirst: jest.fn().mockResolvedValue({ context }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      $transaction: jest.fn((run: (client: typeof transaction) => unknown) => run(transaction)),
    };
    const workflowService = { event: jest.fn().mockResolvedValue({}) };
    const workflowRuntimeDataRepository = {
      findByIdAndLock: jest.fn().mockResolvedValue({
        id: CASE_ID,
        state,
        status: 'active',
        context: contextWhenStored,
        endUserId: 'end-user-1',
      }),
    };
    const storageService = {
      getFileById: jest.fn(({ id }: { id: string }) =>
        Promise.resolve({ id, fileNameInBucket: inBucket ? `bucket/${id}` : null }),
      ),
      fetchFileContent: jest.fn(async ({ id }: { id: string }) => {
        const filePath = path.join(directory, id);

        await writeFile(filePath, contents[id] ?? `photo ${id}`);

        // A photo in a bucket comes as a temporary copy, as StorageService gives it.
        return { filePath, mimeType: 'image/jpeg', ...(inBucket && { isTemporaryCopy: true }) };
      }),
    };
    const client = {
      isConfigured: jest.fn().mockReturnValue(true),
      readDocument: jest.fn().mockResolvedValue(reading),
      matchFaces: jest.fn().mockResolvedValue(face),
    };
    const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
    const cls = { run: jest.fn((_options: unknown, callback: () => unknown) => callback()) };
    const auditService = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new VerificationChecksService(
      prismaService as never,
      workflowService as never,
      workflowRuntimeDataRepository as never,
      storageService as never,
      client as never,
      logger as never,
      cls as never,
      auditService as never,
    );

    /** What was written into the case, and the events that were sent to it. */
    const sent = () => {
      const events = workflowService.event.mock.calls.map(([event]) => event);
      const merge = events.find(event => event.name === 'DEEP_MERGE_CONTEXT');

      return {
        names: events.map(event => event.name as string),
        context: merge?.payload.newContext,
        /** The case's context after the workflow merged the event into it. */
        merged: () =>
          deepMergeWithOptions(
            contextWhenStored,
            merge.payload.newContext,
            merge.payload.arrayMergeOption,
          ),
      };
    };

    return {
      service,
      transaction,
      prismaService,
      workflowService,
      storageService,
      client,
      logger,
      cls,
      auditService,
      sent,
    };
  };

  it('stores what was read and found, and moves the case on to review', async () => {
    const context = await setup();

    await context.service.run(CASE_ID, PROJECT_ID);

    const { names, context: stored } = context.sent();

    expect(names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    expect(stored.documents[0].properties).toEqual({
      firstName: 'ANNA MARIA',
      lastName: 'ERIKSSON',
      documentNumber: 'L898902C3',
      dateOfBirth: '1974-08-12',
      expirationDate: '2032-04-15',
      nationality: 'UTO',
      issuingCountry: 'UTO',
      sex: 'F',
      isFaceMatching: true,
      automaticChecks: 'Nothing found',
    });
    expect(stored.pluginsOutput.identityChecks.documents).toEqual([
      expect.objectContaining({
        documentId: 'passport~passport',
        flags: [],
        // The files the result is about.
        photos: { front: 'file-front', back: undefined, selfie: 'file-selfie' },
        // What was read from them, to tell a reviewer's later correction from it.
        readValues: {
          firstName: 'ANNA MARIA',
          lastName: 'ERIKSSON',
          documentNumber: 'L898902C3',
          dateOfBirth: '1974-08-12',
          expirationDate: '2032-04-15',
          nationality: 'UTO',
          issuingCountry: 'UTO',
          sex: 'F',
        },
        face: expect.objectContaining({ decision: 'match', similarity: 0.71 }),
      }),
    ]);
    // The photos went to the service as they are stored: the front, then selfie against front.
    expect(context.client.readDocument.mock.calls[0][0].content.toString()).toBe(
      'photo file-front',
    );
    expect(context.client.matchFaces.mock.calls[0][0].content.toString()).toBe('photo file-selfie');
    expect(context.client.matchFaces.mock.calls[0][1].content.toString()).toBe('photo file-front');
  });

  it('replaces the lists in the case and leaves the rest of it alone', async () => {
    const context = await setup({
      context: {
        entity: { id: 'user-1' },
        metadata: { returnUrl: 'myapp://done' },
        documents: [
          {
            ...documents()[0],
            // Left from an earlier round.
            properties: { isFaceMatching: true, automaticChecks: 'Nothing found' },
          },
        ],
        pluginsOutput: {
          other: { kept: true },
          identityChecks: {
            checkedAt: 'earlier',
            documents: [
              { documentId: 'passport~passport', flags: ['document-expired'] },
              { documentId: 'gone~gone', flags: [] },
            ],
          },
        },
      },
    });

    context.client.matchFaces.mockResolvedValue({ ...face, decision: 'review' });

    await context.service.run(CASE_ID, PROJECT_ID);

    const merged = context.sent().merged();

    expect(merged.entity).toEqual({ id: 'user-1' });
    expect(merged.metadata).toEqual({ returnUrl: 'myapp://done' });
    expect(merged.pluginsOutput.other).toEqual({ kept: true });
    expect(merged.documents).toHaveLength(1);
    // An uncertain comparison leaves no "matching" behind from the earlier one.
    expect(merged.documents[0].properties).not.toHaveProperty('isFaceMatching');
    expect(merged.documents[0].properties.automaticChecks).toBe(
      'The selfie may not match the portrait',
    );
    expect(merged.documents[0].pages).toEqual(documents()[0]?.pages);
    // One entry per document of the case: the new result, nothing of a document that is gone.
    expect(
      merged.pluginsOutput.identityChecks.documents.map(
        (entry: { documentId: string; flags: string[] }) => [entry.documentId, entry.flags],
      ),
    ).toEqual([['passport~passport', ['face-match-uncertain']]]);
    expect(merged.pluginsOutput.identityChecks.checkedAt).not.toBe('earlier');
  });

  it('names a person the product gave no name for after their document', async () => {
    const context = await setup();

    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.transaction.endUser.updateMany).toHaveBeenCalledWith({
      where: { id: 'end-user-1', projectId: PROJECT_ID, firstName: '', lastName: '' },
      data: { firstName: 'ANNA MARIA', lastName: 'ERIKSSON' },
    });
  });

  it('does not name a person after a machine-readable zone whose check digits fail', async () => {
    const context = await setup();

    context.client.readDocument.mockResolvedValue({
      ...reading,
      mrz: { found: true, valid: false },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.transaction.endUser.updateMany).not.toHaveBeenCalled();
  });

  it('does not name a person after a barcode, which anyone can print', async () => {
    const context = await setup();

    context.client.readDocument.mockResolvedValue({
      ...reading,
      identity: { ...reading.identity, source: 'barcode' },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    const { context: stored } = context.sent();

    expect(context.transaction.endUser.updateMany).not.toHaveBeenCalled();
    expect(stored.documents[0].properties.lastName).toBe('ERIKSSON');
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'identity-read-from-barcode-only',
    ]);
  });

  it('leaves out a value that does not look like what it claims to be', async () => {
    const context = await setup();

    context.client.readDocument.mockResolvedValue({
      ...reading,
      identity: { ...reading.identity, surname: 'javascript:alert(1)' },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    const { context: stored } = context.sent();

    expect(JSON.stringify(stored)).not.toContain('javascript');
    expect(stored.documents[0].properties.firstName).toBe('ANNA MARIA');
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual(['read-value-left-out']);
    expect(context.transaction.endUser.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { firstName: 'ANNA MARIA', lastName: '' } }),
    );
  });

  it('tells the reviewer what the checks found', async () => {
    const context = await setup();

    context.client.matchFaces.mockResolvedValue({
      ...face,
      decision: 'no-match',
      similarity: 0.1,
      thresholds: { ...face.thresholds, calibrated: false },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    const { context: stored } = context.sent();

    expect(stored.documents[0].properties).toMatchObject({
      isFaceMatching: false,
      automaticChecks:
        'The selfie does not match the portrait; ' +
        'The face comparison is not calibrated yet, so its result is a hint only',
    });
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'face-does-not-match',
      'face-thresholds-not-calibrated',
    ]);
  });

  describe('the decision', () => {
    const ENVIRONMENT = ['KYC_AUTOMATIC_DECISIONS', 'KYC_AUTOMATIC_APPROVAL'] as const;
    const before = ENVIRONMENT.map(name => process.env[name]);

    beforeEach(() => ENVIRONMENT.forEach(name => delete process.env[name]));

    afterAll(() =>
      ENVIRONMENT.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      }),
    );

    const noMatch = { ...face, decision: 'no-match' as const, similarity: 0.1 };
    const expired: IDocumentReading = {
      ...reading,
      checks: [
        { name: 'mrz-check-digits', result: 'pass', detail: null },
        { name: 'not-expired', result: 'fail', detail: null },
      ],
    };
    // The zone's name is also printed on the document: the sign that it was read right.
    const namePrinted: IDocumentReading = {
      ...reading,
      checks: [
        ...reading.checks,
        { name: 'name-printed-on-document', result: 'pass', detail: null },
      ],
    };
    /** What a case holds of its last checks when it comes back from a request for new photos. */
    const earlier = (outcome: string, retakes: number, reasons: string[] = []) => ({
      identityChecks: {
        checkedAt: '2026-12-20T10:00:00.000Z',
        automaticDecision: { outcome, reasons, decidedAt: '2026-12-20T10:00:00.000Z', retakes },
        documents: [],
      },
    });
    const decided = (context: { sent: () => { context: Record<string, any> } }) => {
      const { context: stored } = context.sent();

      return {
        documents: stored.documents.map((document: TContext) => document.decision),
        automatic: stored.pluginsOutput.identityChecks.automaticDecision,
      };
    };

    it('leaves a case without findings to a reviewer while approval is off', async () => {
      const context = await setup();

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toEqual({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: [], decidedAt: expect.any(String), retakes: 0 },
      });
      expect(context.sent().names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    });

    it('approves a case without findings when approval is switched on', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup();

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [{ status: 'approved', comment: 'Decided automatically' }],
        automatic: { outcome: 'approve', reasons: [], retakes: 0 },
      });
    });

    it("stores a case as the product's backend then reads it", async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup();

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(toVerificationDetails(context.sent().merged())).toEqual({
        consent: null,
        importedFrom: null,
        automaticDecision: { outcome: 'approve', reasons: [], decidedAt: expect.any(String) },
        documents: [
          {
            type: 'document',
            firstName: 'ANNA MARIA',
            lastName: 'ERIKSSON',
            documentNumber: 'L898902C3',
            dateOfBirth: '1974-08-12',
            expirationDate: '2032-04-15',
            nationality: 'UTO',
            issuingCountry: 'UTO',
            sex: 'F',
            correctedByReviewer: [],
            decision: { status: 'approved', reason: null },
            checks: {
              checkedAt: expect.any(String),
              readFrom: 'mrz',
              machineReadableZoneValid: true,
              findings: [],
              face: { result: 'match', similarity: 0.71, calibrated: true },
            },
          },
        ],
      });
    });

    it("tells the product's backend which values a reviewer changed afterwards", async () => {
      const context = await setup();

      await context.service.run(CASE_ID, PROJECT_ID);

      const stored = context.sent().merged();
      const [document, ...others] = stored.documents;
      const edited = {
        ...stored,
        documents: [
          { ...document, properties: { ...document.properties, lastName: 'Eriksson' } },
          ...others,
        ],
      };

      expect(toVerificationDetails(edited).documents[0]).toMatchObject({
        lastName: 'Eriksson',
        correctedByReviewer: ['lastName'],
      });
    });

    it('takes every value for typed in by a reviewer when the checks did not run', async () => {
      const context = await setup();

      context.client.isConfigured.mockReturnValue(false);
      await context.service.run(CASE_ID, PROJECT_ID);

      const stored = context.sent().merged();
      const [document, ...others] = stored.documents;

      expect(stored.pluginsOutput.identityChecks.documents[0].readValues).toEqual({});
      expect(toVerificationDetails(stored).documents[0]?.correctedByReviewer).toEqual([]);
      expect(
        toVerificationDetails({
          ...stored,
          documents: [
            { ...document, properties: { ...document.properties, firstName: 'Anna' } },
            ...others,
          ],
        }).documents[0]?.correctedByReviewer,
      ).toEqual(['firstName']);
    });

    it("gives the product's backend the reason of a rejection as stored", async () => {
      const context = await setup();

      context.client.readDocument.mockResolvedValue(expired);
      await context.service.run(CASE_ID, PROJECT_ID);

      const details = toVerificationDetails(context.sent().merged());

      expect(details.automaticDecision).toMatchObject({
        outcome: 'reject',
        reasons: [{ code: 'document-expired', description: 'The document has expired' }],
      });
      expect(details.documents[0]).toMatchObject({
        decision: { status: 'rejected', reason: 'The document has expired' },
        checks: { findings: [{ code: 'document-expired' }] },
      });
    });

    it('rejects an expired document, with the finding as the reason', async () => {
      const context = await setup();

      context.client.readDocument.mockResolvedValue(expired);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [{ status: 'rejected', rejectionReason: 'The document has expired' }],
        automatic: { outcome: 'reject', reasons: ['document-expired'], retakes: 0 },
      });
    });

    it('asks for new photos when the face does not match, and counts that it did', async () => {
      const context = await setup();

      context.client.matchFaces.mockResolvedValue(noMatch);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [{ status: 'revision', revisionReason: expect.stringContaining('selfie') }],
        automatic: { outcome: 'retake', reasons: ['face-does-not-match'], retakes: 1 },
      });
    });

    it('rejects a face that still does not match after the person was asked twice', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          pluginsOutput: earlier('retake', 2, ['face-does-not-match']),
        },
      });

      context.client.matchFaces.mockResolvedValue(noMatch);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [{ status: 'rejected' }],
        automatic: { outcome: 'reject', reasons: ['face-does-not-match'], retakes: 2 },
      });
    });

    it('does not reject a face that does not match for the first time after two requests about the document', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          pluginsOutput: earlier('retake', 2, ['document-not-machine-readable']),
        },
      });

      context.client.matchFaces.mockResolvedValue(noMatch);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: ['face-does-not-match'], retakes: 2 },
      });
    });

    it('rejects a document in another name than the product gave', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'Deniz', lastName: 'Öztürk' } },
        },
      });

      context.client.readDocument.mockResolvedValue(namePrinted);
      await context.service.run(CASE_ID, PROJECT_ID);

      const { context: stored } = context.sent();

      expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
        'name-differs-from-the-one-given',
      ]);
      expect(stored.documents[0].properties.automaticChecks).toBe(
        'The name on the document is not the name the product gave for this person',
      );
      expect(decided(context)).toMatchObject({
        documents: [{ status: 'rejected' }],
        automatic: { outcome: 'reject', reasons: ['name-differs-from-the-one-given'] },
      });
    });

    it('accepts the name the product gave, written its own way', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'anna', lastName: 'Eriksson' } },
        },
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context).automatic).toMatchObject({ outcome: 'approve', reasons: [] });
    });

    it('does not hold a name against a person that was not read from a valid zone', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'Deniz', lastName: 'Ozturk' } },
        },
      });

      context.client.readDocument.mockResolvedValue({
        ...reading,
        checks: [{ name: 'mrz-check-digits', result: 'fail', detail: null }],
        mrz: { found: true, valid: false },
      });
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context).automatic).toMatchObject({
        outcome: 'retake',
        reasons: ['mrz-check-digits-failed'],
      });
    });

    it('decides nothing when switched off', async () => {
      process.env.KYC_AUTOMATIC_DECISIONS = 'off';
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup();

      context.client.readDocument.mockResolvedValue(expired);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: [] },
      });
    });

    it('holds a name that is only partly on the document against nobody', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'Anna', lastName: 'Smith' } },
        },
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.sent().context.documents[0].properties.automaticChecks).toBe(
        'The name on the document is not quite the name the product gave for this person',
      );
      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: ['name-may-differ-from-the-one-given'] },
      });
    });

    it('does not reject for a name that is not also printed on the document', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'Deniz', lastName: 'Ozturk' } },
        },
      });

      context.client.readDocument.mockResolvedValue({
        ...reading,
        checks: [...reading.checks, { name: 'name-printed-on-document', result: 'fail' }],
      });
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.sent().context.pluginsOutput.identityChecks.documents[0].flags).toEqual([
        'name-not-found-in-printed-text',
        'name-may-differ-from-the-one-given',
      ]);
      expect(decided(context).automatic).toMatchObject({
        outcome: 'retake',
        reasons: ['name-not-found-in-printed-text'],
      });
    });

    it.each(['unknown', undefined])(
      'does not reject for a name when it could not be told whether it is printed (%s)',
      async result => {
        const context = await setup({
          context: {
            documents: documents(),
            entity: { data: { firstName: 'Deniz', lastName: 'Ozturk' } },
          },
        });

        context.client.readDocument.mockResolvedValue({
          ...reading,
          checks: [
            ...reading.checks,
            ...(result ? [{ name: 'name-printed-on-document', result }] : []),
          ],
        });
        await context.service.run(CASE_ID, PROJECT_ID);

        expect(decided(context)).toMatchObject({
          documents: [undefined],
          automatic: { outcome: 'review', reasons: ['name-may-differ-from-the-one-given'] },
        });
      },
    );

    it('does not approve a person whose name it could not compare', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup({
        context: { documents: documents(), entity: { data: { lastName: 'Иванова' } } },
      });

      context.client.readDocument.mockResolvedValue(namePrinted);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: ['name-may-differ-from-the-one-given'] },
      });
    });

    it('decides nothing for a case a reviewer sent back for new photos of everything', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      // The reviewer left no decision on the new documents; that the case was left to them the
      // last time is what says it is theirs.
      const context = await setup({
        context: { documents: documents(), pluginsOutput: earlier('review', 0) },
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: [] },
      });
    });

    it('nor for a case whose checks ran before there were decisions', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          pluginsOutput: {
            identityChecks: { checkedAt: '2026-12-20T10:00:00.000Z', documents: [] },
          },
        },
      });

      context.client.matchFaces.mockResolvedValue(noMatch);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: [] },
      });
    });

    it('still decides a case that comes back from its own request for new photos', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      const context = await setup({
        context: { documents: documents(), pluginsOutput: earlier('retake', 1) },
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [{ status: 'approved' }],
        automatic: { outcome: 'approve', retakes: 1 },
      });
    });

    it('is not sure about the name of a person whose document gave none', async () => {
      const context = await setup({
        context: {
          documents: documents(),
          entity: { data: { firstName: 'Deniz', lastName: 'Ozturk' } },
        },
      });

      context.client.readDocument.mockResolvedValue({
        ...reading,
        identity: { ...reading.identity, surname: null, givenNames: null },
      });
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.sent().context.pluginsOutput.identityChecks.documents[0].flags).toEqual([
        'name-may-differ-from-the-one-given',
      ]);
      expect(decided(context).automatic.outcome).toBe('review');
    });

    it('leaves a case to a reviewer when the checks could not run', async () => {
      const context = await setup();

      context.client.isConfigured.mockReturnValue(false);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(decided(context)).toMatchObject({
        documents: [undefined],
        automatic: { outcome: 'review', reasons: ['automatic-checks-not-run'] },
      });
    });

    it('decides nothing for a case in which a reviewer already decided a document', async () => {
      process.env.KYC_AUTOMATIC_APPROVAL = 'on';

      // The reviewer approved the passport and asked for a new ID card. The person sent one, and
      // a new selfie, which the passport's portrait is compared with again.
      const context = await setup({
        context: {
          documents: [
            {
              id: 'passport~passport',
              decision: { status: 'approved', comment: 'Looks fine' },
              properties: { lastName: 'ERIKSSON' },
              pages: [page('front', 'file-passport')],
            },
            { id: 'id_card~id_card', properties: {}, pages: [page('front', 'file-card')] },
            { id: 'selfie~selfie', properties: {}, pages: [page('selfie', 'file-selfie-2')] },
          ],
          entity: { data: { firstName: 'Anna', lastName: 'Eriksson' } },
          pluginsOutput: {
            identityChecks: {
              documents: [
                {
                  documentId: 'passport~passport',
                  flags: [],
                  photos: { front: 'file-passport', selfie: 'file-selfie-1' },
                  reading: {
                    source: 'mrz',
                    mrzFound: true,
                    mrzValid: true,
                    checks: [],
                    leftOut: [],
                  },
                },
              ],
            },
          },
        },
      });

      // The new ID card matches the new selfie; the approved passport does not.
      context.client.matchFaces.mockImplementation(async (_selfie: unknown, front: any) =>
        front.content.toString() === 'photo file-passport'
          ? { ...face, decision: 'no-match', similarity: 0.05 }
          : face,
      );
      await context.service.run(CASE_ID, PROJECT_ID);

      const { context: stored } = context.sent();
      const flags = stored.pluginsOutput.identityChecks.documents.map(
        (entry: { documentId: string; flags: string[] }) => [entry.documentId, entry.flags],
      );

      // The passport was compared again, and its name, which was not read again, was not.
      expect(flags).toEqual([
        ['passport~passport', ['face-does-not-match']],
        ['id_card~id_card', []],
      ]);
      expect(decided(context)).toMatchObject({
        documents: [{ status: 'approved', comment: 'Looks fine' }, undefined, undefined],
        automatic: { outcome: 'review', reasons: [], retakes: 0 },
      });
    });

    it('counts each request for new photos, and lets the last finding stand', async () => {
      // Each hand-in finds in the case what the round before stored there.
      const handIn = async (stored?: TContext) => {
        const context = await setup({
          context: { documents: documents(), ...(stored && { pluginsOutput: stored }) },
        });

        context.client.matchFaces.mockResolvedValue(noMatch);
        await context.service.run(CASE_ID, PROJECT_ID);

        return context.sent().context.pluginsOutput as TContext;
      };
      const outcome = (stored: TContext) => {
        const { outcome, retakes } = (stored.identityChecks as any).automaticDecision;

        return [outcome, retakes];
      };

      const first = await handIn();
      const second = await handIn(first);
      const third = await handIn(second);

      expect([first, second, third].map(outcome)).toEqual([
        ['retake', 1],
        ['retake', 2],
        ['reject', 2],
      ]);
    });

    it('records what it decided and why, as the service, before the case moves on', async () => {
      const context = await setup();
      const order: string[] = [];

      context.auditService.record.mockImplementation(async () => void order.push('audit'));
      context.workflowService.event.mockImplementation(
        async ({ name }: { name: string }) => void order.push(name),
      );
      context.client.readDocument.mockResolvedValue(expired);
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.auditService.record).toHaveBeenCalledWith(
        [
          {
            projectId: PROJECT_ID,
            verificationId: CASE_ID,
            action: 'verification.decided_automatically',
            actor: { type: 'system' },
            detail: { outcome: 'reject', reasons: 'document-expired' },
          },
        ],
        context.transaction,
      );
      expect(order).toEqual(['DEEP_MERGE_CONTEXT', 'audit', 'CHECKS_DONE']);
    });

    it('does not move a case on whose decision could not be recorded', async () => {
      const context = await setup();

      context.auditService.record.mockRejectedValue(new Error('no database'));
      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.sent().names).not.toContain('CHECKS_DONE');
    });
  });

  it('does not compare a selfie with itself when it was also sent as the document', async () => {
    const context = await setup({
      contents: { 'file-front': 'one picture', 'file-selfie': 'one picture' },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    const { context: stored } = context.sent();

    expect(context.client.matchFaces).not.toHaveBeenCalled();
    expect(stored.documents[0].properties).not.toHaveProperty('isFaceMatching');
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'selfie-same-as-document-photo',
    ]);
  });

  describe('a hand-in after new photos were asked for', () => {
    const sha256 = (text: string) =>
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      (require('node:crypto') as typeof import('node:crypto'))
        .createHash('sha256')
        .update(text)
        .digest('hex');
    const resent = (earlier: Record<string, unknown>) => ({
      documents: documents(),
      pluginsOutput: {
        identityChecks: {
          documents: [{ documentId: 'passport~passport', flags: [], photos: {}, ...earlier }],
        },
      },
    });

    it('keeps a fingerprint of each photo it checked', async () => {
      const context = await setup();

      await context.service.run(CASE_ID, PROJECT_ID);

      expect(context.sent().context.pluginsOutput.identityChecks.documents[0].hashes).toEqual({
        front: sha256('photo file-front'),
        selfie: sha256('photo file-selfie'),
      });
    });

    it('flags a photo that is the same file as one handed in before', async () => {
      const context = await setup({
        context: resent({ hashes: { front: sha256('photo file-front'), selfie: 'f'.repeat(64) } }),
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      const [entry] = context.sent().context.pluginsOutput.identityChecks.documents;

      expect(entry.flags).toContain('photo-same-as-earlier-hand-in');
      expect(context.sent().context.documents[0].properties.automaticChecks).toContain(
        'A photo is the same file as one handed in before new photos were asked for',
      );
      // Remembered for the hand-in after this one.
      expect(entry.earlierHashes).toEqual([sha256('photo file-front'), 'f'.repeat(64)]);
    });

    it('also remembers the photos of hand-ins before the last one', async () => {
      const context = await setup({
        context: resent({ earlierHashes: [sha256('photo file-selfie')], hashes: {} }),
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      const [entry] = context.sent().context.pluginsOutput.identityChecks.documents;

      expect(entry.flags).toContain('photo-same-as-earlier-hand-in');
    });

    it('does not flag a photo that was kept from the last hand-in', async () => {
      const context = await setup({
        context: resent({
          photos: { front: 'file-front', selfie: 'file-selfie' },
          hashes: { front: sha256('photo file-front'), selfie: sha256('photo file-selfie') },
        }),
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      const [entry] = context.sent().context.pluginsOutput.identityChecks.documents;

      expect(entry.flags).toEqual([]);
    });

    it('does not flag new photos, nor take anything else for a fingerprint', async () => {
      const context = await setup({
        context: resent({ hashes: { front: 'f'.repeat(64), selfie: 'photo file-front' } }),
      });

      await context.service.run(CASE_ID, PROJECT_ID);

      const [entry] = context.sent().context.pluginsOutput.identityChecks.documents;

      expect(entry.flags).toEqual([]);
      expect(entry.earlierHashes).toEqual(['f'.repeat(64)]);
    });
  });

  it('sends a case to review unchecked when the service is not set up', async () => {
    const context = await setup();

    context.client.isConfigured.mockReturnValue(false);

    await context.service.run(CASE_ID, PROJECT_ID);

    const { names, context: stored } = context.sent();

    expect(names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'automatic-checks-not-run',
    ]);
    expect(stored.documents[0].properties).toEqual({
      automaticChecks: 'The automatic checks did not run',
    });
    expect(context.storageService.fetchFileContent).not.toHaveBeenCalled();
    expect(context.transaction.endUser.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['the service does not answer', new VerificationServiceError('unavailable', 'no answer')],
    ['something unexpected goes wrong', new Error('unexpected')],
  ])('leaves a case waiting while %s, then gives up', async (_, error) => {
    const context = await setup();

    context.client.readDocument.mockRejectedValue(error);

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await context.service.run(CASE_ID, PROJECT_ID);
    }

    // Still waiting: the regular sweep tries again.
    expect(context.sent().names).toEqual([]);

    await context.service.run(CASE_ID, PROJECT_ID);

    const { names, context: stored } = context.sent();

    expect(names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    expect(stored.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'automatic-checks-not-run',
    ]);
  });

  it('stops asking the service for a case whose result cannot be stored', async () => {
    const context = await setup();

    context.workflowService.event.mockRejectedValue(new Error('database'));

    for (let attempt = 1; attempt <= 7; attempt += 1) {
      await context.service.run(CASE_ID, PROJECT_ID);
    }

    // Five tries with the service, then only the attempt to store that the checks did not run.
    expect(context.client.readDocument).toHaveBeenCalledTimes(5);
    expect(context.logger.error).toHaveBeenCalledTimes(7);

    context.workflowService.event.mockReset().mockResolvedValue({});
    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.sent().context.pluginsOutput.identityChecks.documents[0].flags).toEqual([
      'automatic-checks-not-run',
    ]);
  });

  it('keeps what an error says about a person out of the log', async () => {
    const context = await setup();

    context.workflowService.event.mockRejectedValue(
      Object.assign(new Error("Invalid data: { firstName: 'ANNA MARIA' }"), { code: 'P2002' }),
    );

    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.logger.error).toHaveBeenCalledWith('The automatic checks of a case failed', {
      caseId: CASE_ID,
      reason: 'Error P2002',
    });
    expect(JSON.stringify(context.logger.error.mock.calls)).not.toContain('ANNA');
  });

  it('flags a photo the service refuses and moves on', async () => {
    const context = await setup();

    context.client.readDocument.mockRejectedValue(
      new VerificationServiceError('refused', 'image: not an image'),
    );

    await context.service.run(CASE_ID, PROJECT_ID);

    const { names, context: stored } = context.sent();

    expect(names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    expect(stored.pluginsOutput.identityChecks.documents[0]).toMatchObject({
      flags: ['photo-not-usable'],
      problem: 'image: not an image',
    });
  });

  describe('a case with a document a reviewer approved', () => {
    const approved = (selfie: string) => ({
      documents: [
        {
          id: 'passport~passport',
          decision: { status: 'approved' },
          properties: {
            lastName: 'ERIKSSON',
            isFaceMatching: true,
            automaticChecks: 'The document has expired',
          },
          pages: [page('front', 'file-passport')],
        },
        { id: 'id_card~id_card', properties: {}, pages: [page('card')] },
        { id: 'selfie~selfie', properties: {}, pages: [page('selfie', selfie)] },
      ],
      pluginsOutput: {
        identityChecks: {
          documents: [
            {
              documentId: 'passport~passport',
              flags: ['document-expired'],
              photos: { front: 'file-passport', selfie: 'file-selfie-1' },
              reading: {
                source: 'mrz',
                mrzFound: true,
                mrzValid: true,
                checks: [{ name: 'not-expired', result: 'fail' }],
                leftOut: [],
              },
              readValues: { lastName: 'ERIKSEN' },
              face: { decision: 'match' },
            },
            { documentId: 'id_card~id_card', flags: ['document-expired'], photos: {} },
          ],
        },
      },
    });
    const flagsByDocument = (stored: TContext) =>
      (stored.pluginsOutput as any).identityChecks.documents.map(
        (entry: { documentId: string; flags: string[] }) => [entry.documentId, entry.flags],
      );

    it('checks only the other documents and keeps its result', async () => {
      const context = await setup({ context: approved('file-selfie-1') });

      await context.service.run(CASE_ID, PROJECT_ID);

      const { context: stored } = context.sent();

      expect(context.client.readDocument).toHaveBeenCalledTimes(1);
      expect(context.client.matchFaces).toHaveBeenCalledTimes(1);
      expect(stored.documents[0].properties).toEqual({
        lastName: 'ERIKSSON',
        isFaceMatching: true,
        automaticChecks: 'The document has expired',
      });
      expect(stored.documents[1].properties.lastName).toBe('ERIKSSON');
      expect(flagsByDocument(stored)).toEqual([
        ['passport~passport', ['document-expired']],
        ['id_card~id_card', []],
      ]);
    });

    it('still says a document was never read after only its portrait was compared', async () => {
      const unread = approved('file-selfie-2');

      // The service was down when the passport was first checked, and it was approved anyway.
      unread.pluginsOutput.identityChecks.documents[0] = {
        documentId: 'passport~passport',
        flags: ['automatic-checks-not-run'],
        photos: { front: 'file-passport', selfie: 'file-selfie-1' },
      } as never;

      const context = await setup({ context: unread });

      await context.service.run(CASE_ID, PROJECT_ID);

      const { context: stored } = context.sent();

      expect(stored.documents[0].properties.automaticChecks).toBe(
        'The automatic checks did not run',
      );
      expect(flagsByDocument(stored)[0]).toEqual([
        'passport~passport',
        ['automatic-checks-not-run'],
      ]);
      // Nothing on record says what was read, so nothing is claimed about it.
      expect(stored.pluginsOutput.identityChecks.documents[0]).not.toHaveProperty('readValues');
    });

    it('keeps what was read from it when the comparison cannot run either', async () => {
      const context = await setup({ context: approved('file-selfie-2') });

      context.client.isConfigured.mockReturnValue(false);
      await context.service.run(CASE_ID, PROJECT_ID);

      const stored = context.sent().merged();
      const [passport, card] = stored.pluginsOutput.identityChecks.documents;

      // The passport's values were read once and are still there; the card never had any.
      expect(passport).toMatchObject({
        documentId: 'passport~passport',
        readValues: { lastName: 'ERIKSEN' },
      });
      expect(card).toMatchObject({ documentId: 'id_card~id_card', readValues: {} });
      expect(
        toVerificationDetails(stored).documents.map(document => document.correctedByReviewer),
      ).toEqual([['lastName'], []]);
    });

    it('compares its portrait again once the selfie was replaced', async () => {
      const context = await setup({ context: approved('file-selfie-2') });

      context.client.matchFaces.mockResolvedValue({ ...face, decision: 'no-match' });

      await context.service.run(CASE_ID, PROJECT_ID);

      const { context: stored } = context.sent();

      // Read once (the ID card), compared twice (both documents against the new selfie).
      expect(context.client.readDocument).toHaveBeenCalledTimes(1);
      expect(context.client.matchFaces).toHaveBeenCalledTimes(2);
      expect(stored.documents[0].properties).toEqual({
        lastName: 'ERIKSSON',
        isFaceMatching: false,
        automaticChecks: 'The document has expired; The selfie does not match the portrait',
      });
      expect(stored.documents[0].decision).toEqual({ status: 'approved' });
      expect(
        stored.pluginsOutput.identityChecks.documents.find(
          (entry: { documentId: string }) => entry.documentId === 'passport~passport',
        ),
      ).toMatchObject({
        flags: ['document-expired', 'face-does-not-match'],
        photos: { front: 'file-passport', selfie: 'file-selfie-2' },
        reading: { source: 'mrz' },
        // Still what the machine read, which the reviewer corrected before approving.
        readValues: { lastName: 'ERIKSEN' },
      });
    });
  });

  it('writes nothing into a case that has left the checks meanwhile', async () => {
    const context = await setup({ state: 'manual_review' });

    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.sent().names).toEqual([]);
  });

  it('writes nothing when the case holds other photos than the ones that were checked', async () => {
    const context = await setup({
      contextWhenStored: {
        documents: [{ ...documents()[0], pages: [page('front', 'file-front-2'), page('selfie')] }],
      },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    // The case stays in its checks; the next sweep runs them on what it holds now.
    expect(context.sent().names).toEqual([]);
    expect(context.transaction.endUser.updateMany).not.toHaveBeenCalled();
  });

  it('does nothing for a case that does not wait for its checks', async () => {
    const context = await setup();

    context.prismaService.workflowRuntimeData.findFirst.mockResolvedValue(null);

    await context.service.run(CASE_ID, PROJECT_ID);

    expect(context.client.readDocument).not.toHaveBeenCalled();
    expect(context.sent().names).toEqual([]);
    expect(context.prismaService.workflowRuntimeData.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: CASE_ID,
          projectId: PROJECT_ID,
          state: 'automatic_checks',
          status: 'active',
          workflowDefinition: { name: 'kyc_link' },
        },
      }),
    );
  });

  it('removes the copies of photos that were downloaded from a bucket', async () => {
    const context = await setup({ inBucket: true });

    await context.service.run(CASE_ID, PROJECT_ID);

    await expect(stat(path.join(directory, 'file-front'))).rejects.toThrow();
    await expect(stat(path.join(directory, 'file-selfie'))).rejects.toThrow();
  });

  it('leaves a photo that is stored on disk where it is', async () => {
    const context = await setup();

    await context.service.run(CASE_ID, PROJECT_ID);

    await expect(stat(path.join(directory, 'file-front'))).resolves.toBeDefined();
  });

  it('checks more documents than it reads at most without reading the rest', async () => {
    const context = await setup({
      context: {
        documents: [
          ...['a', 'b', 'c', 'd'].map(name => ({
            id: `${name}~${name}`,
            properties: {},
            pages: [page('front', `file-${name}`)],
          })),
          { id: 'selfie~selfie', pages: [page('selfie')] },
        ],
      },
    });

    await context.service.run(CASE_ID, PROJECT_ID);

    const { context: stored } = context.sent();

    expect(context.client.readDocument).toHaveBeenCalledTimes(3);
    expect(stored.pluginsOutput.identityChecks.documents[3]).toMatchObject({
      documentId: 'd~d',
      flags: ['automatic-checks-not-run'],
    });
  });

  describe('start', () => {
    it('moves on to the next case when a run never ends', async () => {
      const context = await setup();

      Object.assign(context.service, { maxRunMs: 30 });
      // The first case hangs on the service; the second is answered.
      context.client.readDocument
        .mockImplementationOnce(() => new Promise(() => undefined))
        .mockResolvedValue(reading);

      context.service.start('case-1', PROJECT_ID);
      context.service.start('case-2', PROJECT_ID);

      for (let waited = 0; waited < 200 && context.sent().names.length < 2; waited += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }

      expect(context.sent().names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
      expect(context.logger.error).toHaveBeenCalledWith(
        'The automatic checks of a case took too long and were left',
        { caseId: 'case-1' },
      );
    });

    it('never throws, whatever happens', async () => {
      const context = await setup();

      context.prismaService.workflowRuntimeData.findFirst.mockRejectedValue(new Error('database'));

      expect(() => context.service.start(CASE_ID, PROJECT_ID)).not.toThrow();
      await new Promise(resolve => setImmediate(resolve));
      expect(context.logger.error).toHaveBeenCalled();
    });

    it('runs in a context of its own, not that of the request that handed in', async () => {
      const context = await setup();

      context.service.start(CASE_ID, PROJECT_ID);
      await new Promise(resolve => setImmediate(resolve));

      expect(context.cls.run).toHaveBeenCalledWith({ ifNested: 'override' }, expect.any(Function));
    });

    it('checks one case at a time', async () => {
      const context = await setup();
      let running = 0;
      let mostAtOnce = 0;

      context.client.readDocument.mockImplementation(async () => {
        running += 1;
        mostAtOnce = Math.max(mostAtOnce, running);
        await new Promise(resolve => setTimeout(resolve, 5));
        running -= 1;

        return reading;
      });

      context.service.start('case-1', PROJECT_ID);
      context.service.start('case-2', PROJECT_ID);
      context.service.start('case-3', PROJECT_ID);

      for (let waited = 0; waited < 200 && context.sent().names.length < 6; waited += 1) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }

      expect(context.client.readDocument).toHaveBeenCalledTimes(3);
      expect(mostAtOnce).toBe(1);
    });
  });

  describe('sweep', () => {
    it('runs the checks of the cases it finds waiting', async () => {
      const context = await setup();

      context.prismaService.workflowRuntimeData.findMany.mockResolvedValue([
        { id: CASE_ID, projectId: PROJECT_ID },
      ]);

      await context.service.sweep();

      expect(context.sent().names).toEqual(['DEEP_MERGE_CONTEXT', 'CHECKS_DONE']);
    });

    it('looks only for verifications that have waited longer than a run can take', async () => {
      const context = await setup();
      const before = Date.now();

      await context.service.sweep();

      const [{ where }] = context.prismaService.workflowRuntimeData.findMany.mock.calls[0];

      expect(where).toMatchObject({
        state: 'automatic_checks',
        status: 'active',
        workflowDefinition: { name: 'kyc_link' },
      });
      expect(where.updatedAt.lt.getTime()).toBeLessThanOrEqual(before - 10 * 60 * 1000);
    });

    it('survives a database that cannot be asked', async () => {
      const context = await setup();

      context.prismaService.workflowRuntimeData.findMany.mockRejectedValue(new Error('database'));

      await expect(context.service.sweep()).resolves.toBeUndefined();
      expect(context.logger.error).toHaveBeenCalled();
    });
  });
});
