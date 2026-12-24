import {
  decide,
  getDecisionSettings,
  getEarlierOutcome,
  getEarlierRetakeReasons,
  getRetakesSoFar,
  type IDecidedDocument,
  Outcome,
  toDocumentDecision,
  toRetakeAdvice,
} from './automatic-decision';
import { CheckFlag, type TCheckFlag } from './check-results';

const settings = { enabled: true, approval: false, maxRetakes: 2 };
const approving = { ...settings, approval: true };

const document = (flags: TCheckFlag[] = [], overrides: Partial<IDecidedDocument> = {}) => ({
  flags,
  reading: { source: 'mrz', mrzValid: true },
  face: { decision: 'match', calibrated: true },
  ...overrides,
});

describe('getDecisionSettings', () => {
  it('decides, and does not approve, unless told otherwise', () => {
    expect(getDecisionSettings({})).toEqual({ enabled: true, approval: false, maxRetakes: 2 });
  });

  it('reads the two switches', () => {
    expect(getDecisionSettings({ KYC_AUTOMATIC_DECISIONS: 'off' }).enabled).toBe(false);
    expect(getDecisionSettings({ KYC_AUTOMATIC_DECISIONS: ' OFF ' }).enabled).toBe(false);

    for (const value of ['false', '0', 'no', 'disabled', 'False']) {
      expect(getDecisionSettings({ KYC_AUTOMATIC_DECISIONS: value }).enabled).toBe(false);
    }

    expect(getDecisionSettings({ KYC_AUTOMATIC_DECISIONS: 'on' }).enabled).toBe(true);
    expect(getDecisionSettings({ KYC_AUTOMATIC_APPROVAL: 'on' }).approval).toBe(true);
  });

  it('approves on nothing but "on"', () => {
    for (const value of ['true', '1', 'yes', 'enabled', '']) {
      expect(getDecisionSettings({ KYC_AUTOMATIC_APPROVAL: value }).approval).toBe(false);
    }
  });
});

describe('decide', () => {
  it('leaves a case without findings to a reviewer while approval is off', () => {
    expect(decide([document()], 0, settings)).toEqual({ outcome: Outcome.REVIEW, reasons: [] });
  });

  it('approves a case without findings when approval is on', () => {
    expect(decide([document()], 0, approving)).toEqual({ outcome: Outcome.APPROVE, reasons: [] });
  });

  it.each([
    ['read from a barcode', { reading: { source: 'barcode', mrzValid: false } }],
    ['with a zone that is not valid', { reading: { source: 'mrz', mrzValid: false } }],
    ['that was not read', { reading: undefined }],
    ['without a face comparison', { face: undefined }],
    ['whose face is not a clear match', { face: { decision: 'review', calibrated: true } }],
    ['compared on thresholds nobody measured', { face: { decision: 'match', calibrated: false } }],
  ])('does not approve a document %s, even without findings', (_name, overrides) => {
    expect(decide([document([], overrides)], 0, approving).outcome).toBe(Outcome.REVIEW);
  });

  it('does not approve while the face thresholds are not measured', () => {
    expect(decide([document([CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED])], 0, approving)).toEqual({
      outcome: Outcome.REVIEW,
      reasons: [CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED],
    });
  });

  it('does not approve a case with a document that has a finding next to one that has none', () => {
    expect(
      decide([document(), document([CheckFlag.IDENTITY_FROM_BARCODE])], 0, approving).outcome,
    ).toBe(Outcome.REVIEW);
  });

  it('rejects an expired document and a name that is another person’s at once', () => {
    expect(decide([document([CheckFlag.EXPIRED])], 0, settings)).toEqual({
      outcome: Outcome.REJECT,
      reasons: [CheckFlag.EXPIRED],
    });
    expect(decide([document([CheckFlag.NAME_DIFFERS])], 0, settings).outcome).toBe(Outcome.REJECT);
  });

  it('asks for new photos instead when the date may have been misread', () => {
    const inDoubt = [document([CheckFlag.EXPIRED, CheckFlag.VALUE_LEFT_OUT])];

    expect(decide(inDoubt, 0, settings)).toEqual({
      outcome: Outcome.RETAKE,
      reasons: [CheckFlag.EXPIRED, CheckFlag.VALUE_LEFT_OUT],
    });
    // And never rejects for it: once the retakes are used up, a reviewer looks.
    expect(decide(inDoubt, 2, settings).outcome).toBe(Outcome.REVIEW);
  });

  it('does not reject for a name that is not also printed on the document', () => {
    // Check digits do not cover the name: read wrong, it is in the zone and nowhere else.
    const misread = [document([CheckFlag.NAME_NOT_PRINTED, CheckFlag.NAME_DIFFERS])];

    expect(decide(misread, 0, settings).outcome).toBe(Outcome.RETAKE);
    expect(decide(misread, 2, settings).outcome).toBe(Outcome.REVIEW);
  });

  it('leaves a name that may be the same in another spelling to a reviewer', () => {
    expect(decide([document([CheckFlag.NAME_MAY_DIFFER])], 0, approving)).toEqual({
      outcome: Outcome.REVIEW,
      reasons: [CheckFlag.NAME_MAY_DIFFER],
    });
  });

  it('asks for a new selfie when the face does not match, and rejects when it still does not', () => {
    const noMatch = [document([CheckFlag.FACE_NO_MATCH])];

    expect(decide(noMatch, 0, settings)).toEqual({
      outcome: Outcome.RETAKE,
      reasons: [CheckFlag.FACE_NO_MATCH],
    });
    expect(decide(noMatch, 1, settings, [CheckFlag.FACE_NO_MATCH]).outcome).toBe(Outcome.RETAKE);
    expect(decide(noMatch, 2, settings, [CheckFlag.FACE_NO_MATCH])).toEqual({
      outcome: Outcome.REJECT,
      reasons: [CheckFlag.FACE_NO_MATCH],
    });
  });

  it('does not reject a face the person was never asked to photograph again', () => {
    const noMatch = [document([CheckFlag.FACE_NO_MATCH])];

    // Both requests were about the document. This is the first time the face does not match,
    // and no request is left to ask with.
    expect(decide(noMatch, 2, settings, [CheckFlag.NOT_MACHINE_READABLE])).toEqual({
      outcome: Outcome.REVIEW,
      reasons: [CheckFlag.FACE_NO_MATCH],
    });
    expect(decide(noMatch, 2, settings).outcome).toBe(Outcome.REVIEW);
  });

  it('does not reject for a face compared on thresholds nobody measured', () => {
    const noMatch = [document([CheckFlag.FACE_NO_MATCH, CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED])];

    expect(decide(noMatch, 0, settings)).toEqual({
      outcome: Outcome.RETAKE,
      reasons: [CheckFlag.FACE_NO_MATCH],
    });
    expect(decide(noMatch, 2, settings)).toEqual({
      outcome: Outcome.REVIEW,
      reasons: [CheckFlag.FACE_NO_MATCH, CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED],
    });
  });

  it.each([
    CheckFlag.PHOTO_NOT_USABLE,
    CheckFlag.PHOTO_MISSING,
    CheckFlag.NOT_MACHINE_READABLE,
    CheckFlag.VALUE_LEFT_OUT,
    CheckFlag.MRZ_CHECK_DIGITS_FAILED,
    CheckFlag.SIDES_DIFFER,
    CheckFlag.NAME_NOT_PRINTED,
    CheckFlag.NO_PORTRAIT,
    CheckFlag.SELFIE_IS_DOCUMENT_PHOTO,
    // A photo sent again may be a good one the person had no reason to replace.
    CheckFlag.PHOTO_HANDED_IN_BEFORE,
    CheckFlag.FACE_UNCERTAIN,
    CheckFlag.FACE_NOT_COMPARABLE,
  ])('asks for new photos for %s, and for a reviewer when they do not help', flag => {
    expect(decide([document([flag])], 0, settings).outcome).toBe(Outcome.RETAKE);
    expect(decide([document([flag])], 2, settings).outcome).toBe(Outcome.REVIEW);
  });

  it('rejects, of all findings, only for these', () => {
    // In the worst case for the person: asked about this very finding the last time.
    const rejected = (retakes: number) =>
      Object.values(CheckFlag).filter(
        flag => decide([document([flag])], retakes, settings, [flag]).outcome === Outcome.REJECT,
      );

    expect(rejected(0)).toEqual([CheckFlag.EXPIRED, CheckFlag.NAME_DIFFERS]);
    expect(rejected(2)).toEqual([
      CheckFlag.EXPIRED,
      CheckFlag.NAME_DIFFERS,
      CheckFlag.FACE_NO_MATCH,
    ]);
  });

  it('decides the case by its worst document', () => {
    expect(
      decide([document([CheckFlag.NO_PORTRAIT]), document([CheckFlag.EXPIRED])], 0, settings),
    ).toEqual({ outcome: Outcome.REJECT, reasons: [CheckFlag.EXPIRED] });
    // A finding of one document does not put another document's reading in doubt.
    expect(
      decide([document([CheckFlag.VALUE_LEFT_OUT]), document([CheckFlag.EXPIRED])], 0, settings)
        .outcome,
    ).toBe(Outcome.REJECT);
  });

  it.each([CheckFlag.CHECKS_NOT_RUN, CheckFlag.IDENTITY_FROM_BARCODE])(
    'leaves %s to a reviewer, whose finding new photos would not change',
    flag => {
      expect(decide([document([flag])], 0, settings)).toEqual({
        outcome: Outcome.REVIEW,
        reasons: [flag],
      });
    },
  );

  it('rejects when one finding rejects, whatever else was found', () => {
    expect(
      decide(
        [document([CheckFlag.FACE_UNCERTAIN, CheckFlag.NAME_DIFFERS, CheckFlag.CHECKS_NOT_RUN])],
        0,
        settings,
      ),
    ).toEqual({ outcome: Outcome.REJECT, reasons: [CheckFlag.NAME_DIFFERS] });
  });

  it('asks the person before it asks a reviewer', () => {
    expect(
      decide([document([CheckFlag.IDENTITY_FROM_BARCODE, CheckFlag.FACE_UNCERTAIN])], 0, settings),
    ).toEqual({ outcome: Outcome.RETAKE, reasons: [CheckFlag.FACE_UNCERTAIN] });
  });

  it('names a finding of several documents once', () => {
    expect(
      decide([document([CheckFlag.NO_PORTRAIT]), document([CheckFlag.NO_PORTRAIT])], 0, settings)
        .reasons,
    ).toEqual([CheckFlag.NO_PORTRAIT]);
  });

  it('leaves a finding it does not know to a reviewer', () => {
    expect(decide([document(['something-new' as TCheckFlag])], 0, approving).outcome).toBe(
      Outcome.REVIEW,
    );
  });

  it('decides nothing when switched off, or for a case without documents', () => {
    const off = { ...approving, enabled: false };

    expect(decide([document([CheckFlag.EXPIRED])], 0, off).outcome).toBe(Outcome.REVIEW);
    expect(decide([document()], 0, off).outcome).toBe(Outcome.REVIEW);
    expect(decide([], 0, approving).outcome).toBe(Outcome.REVIEW);
  });
});

describe('toDocumentDecision', () => {
  it('stores nothing on the documents of a case left to a reviewer', () => {
    expect(toDocumentDecision({ outcome: Outcome.REVIEW, reasons: [] })).toBeUndefined();
  });

  it('approves', () => {
    expect(toDocumentDecision({ outcome: Outcome.APPROVE, reasons: [] })).toEqual({
      status: 'approved',
      comment: 'Decided automatically',
    });
  });

  it('rejects with the findings, in a reviewer’s words', () => {
    expect(
      toDocumentDecision({
        outcome: Outcome.REJECT,
        reasons: [CheckFlag.EXPIRED, CheckFlag.NAME_DIFFERS],
      }),
    ).toEqual({
      status: 'rejected',
      comment: 'Decided automatically',
      rejectionReason:
        'The document has expired; The name on the document is not the name the product gave for this person',
    });
  });

  it('sends back with advice for the person', () => {
    expect(
      toDocumentDecision({ outcome: Outcome.RETAKE, reasons: [CheckFlag.FACE_NO_MATCH] }),
    ).toEqual({
      status: 'revision',
      comment: 'Decided automatically',
      revisionReason: expect.stringContaining('selfie'),
    });
  });
});

describe('toRetakeAdvice', () => {
  it('says each thing once', () => {
    const advice = toRetakeAdvice([
      CheckFlag.NO_PORTRAIT,
      CheckFlag.MRZ_CHECK_DIGITS_FAILED,
      CheckFlag.FACE_UNCERTAIN,
      CheckFlag.FACE_NOT_COMPARABLE,
    ]);

    expect(advice.match(/could not read your document/g)).toHaveLength(1);
    expect(advice.match(/selfie/g)).toHaveLength(1);
  });

  it('fits what the verification page shows of a reason, whatever was found', () => {
    expect(toRetakeAdvice(Object.values(CheckFlag)).length).toBeLessThanOrEqual(300);
  });

  it('tells the person nothing of what the checks found', () => {
    expect(toRetakeAdvice(Object.values(CheckFlag))).not.toMatch(/mrz|barcode|threshold|digit/i);
  });
});

describe('getEarlierOutcome', () => {
  it('reads what was decided the last time', () => {
    expect(getEarlierOutcome({ automaticDecision: { outcome: 'retake', retakes: 1 } })).toBe(
      'retake',
    );
  });

  it('has none for checks stored before there were decisions, or for anything else', () => {
    for (const value of [undefined, null, 'x', {}, { checkedAt: '2026-12-01T00:00:00.000Z' }]) {
      expect(getEarlierOutcome(value)).toBeUndefined();
    }
  });
});

describe('getEarlierRetakeReasons', () => {
  it('reads the findings behind the last request for new photos', () => {
    expect(
      getEarlierRetakeReasons({
        automaticDecision: { outcome: 'retake', reasons: ['face-does-not-match'], retakes: 1 },
      }),
    ).toEqual(['face-does-not-match']);
  });

  it('has none when the last decision was another one, or nothing usable is stored', () => {
    for (const value of [
      undefined,
      {},
      { automaticDecision: { outcome: 'review', reasons: ['face-does-not-match'] } },
      { automaticDecision: { outcome: 'retake', reasons: 'face-does-not-match' } },
      { automaticDecision: { outcome: 'retake' } },
    ]) {
      expect(getEarlierRetakeReasons(value)).toEqual([]);
    }

    expect(
      getEarlierRetakeReasons({ automaticDecision: { outcome: 'retake', reasons: [1, 'a'] } }),
    ).toEqual(['a']);
  });
});

describe('getRetakesSoFar', () => {
  it('reads the number stored with the checks', () => {
    expect(getRetakesSoFar({ automaticDecision: { retakes: 2 } })).toBe(2);
  });

  it('takes anything else as none', () => {
    for (const value of [undefined, null, 'x', {}, { automaticDecision: { retakes: '2' } }]) {
      expect(getRetakesSoFar(value)).toBe(0);
    }

    expect(getRetakesSoFar({ automaticDecision: { retakes: -1 } })).toBe(0);
    expect(getRetakesSoFar({ automaticDecision: { retakes: 1.5 } })).toBe(0);
  });
});
