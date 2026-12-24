import { CheckFlag, describeFlags, type TCheckFlag } from './check-results';

/**
 * What becomes of a verification once its automatic checks are done, without a reviewer.
 *
 * - approve: every check ran and found nothing. Only when automatic approval is switched on.
 * - reject: a finding new photos cannot change.
 * - retake: a finding new photos may change; the person is asked for them.
 * - review: nothing here can settle it, so a reviewer decides, as for every case before.
 */
export const Outcome = {
  APPROVE: 'approve',
  REJECT: 'reject',
  RETAKE: 'retake',
  REVIEW: 'review',
} as const;

export type TOutcome = (typeof Outcome)[keyof typeof Outcome];

export interface IDecisionSettings {
  /** Off: every case goes to a reviewer, as before there were automatic decisions. */
  enabled: boolean;
  /** Off: a case without findings still goes to a reviewer. */
  approval: boolean;
  /** How often a person is asked for new photos before a finding stands. */
  maxRetakes: number;
}

const MAX_RETAKES = 2;

const OFF = ['off', 'false', '0', 'no', 'disabled'];

/**
 * KYC_AUTOMATIC_DECISIONS: "off" (or false, 0, no, disabled) sends every case to a reviewer;
 * anything else, and no value at all, decides.
 * KYC_AUTOMATIC_APPROVAL: only "on" approves without a reviewer. The checks tell a matching
 * face from another one, not a live person from a photo of one, so this stays off until
 * something else stands against a photo held up to the camera.
 */
export const getDecisionSettings = (
  environment: Record<string, string | undefined> = process.env,
): IDecisionSettings => ({
  enabled: !OFF.includes(environment.KYC_AUTOMATIC_DECISIONS?.trim().toLowerCase() ?? ''),
  approval: environment.KYC_AUTOMATIC_APPROVAL?.trim().toLowerCase() === 'on',
  maxRetakes: MAX_RETAKES,
});

interface IRule {
  /** While the person can still be asked for new photos. */
  first: TOutcome;
  /** Once they have been asked as often as allowed and the finding is still there. */
  last: TOutcome;
}

const always = (outcome: TOutcome): IRule => ({ first: outcome, last: outcome });
const retakeThen = (last: TOutcome): IRule => ({ first: Outcome.RETAKE, last });

/**
 * What each finding leads to.
 *
 * Findings a better photo can clear ask for one first. What remains after that goes to a
 * reviewer, with one exception: a face that is another person's is rejected, if the person was
 * asked for a new selfie for that reason the last time. Nothing else is
 * rejected after a retake, because nothing else says enough about the person: a zone that
 * cannot be read or check digits that fail may be the reading's fault, and a photo sent a
 * second time may be a good one the person had no reason to replace. See IN_DOUBT_NEXT_TO for
 * when a finding is not trusted enough to reject for.
 */
const RULES: Record<TCheckFlag, IRule> = {
  // Nothing was looked at: asking for new photos would not change that.
  [CheckFlag.CHECKS_NOT_RUN]: always(Outcome.REVIEW),
  [CheckFlag.PHOTO_NOT_USABLE]: retakeThen(Outcome.REVIEW),
  [CheckFlag.PHOTO_MISSING]: retakeThen(Outcome.REVIEW),
  [CheckFlag.NOT_MACHINE_READABLE]: retakeThen(Outcome.REVIEW),
  // Read, but from something anyone can print: a person has to look at the document.
  [CheckFlag.IDENTITY_FROM_BARCODE]: always(Outcome.REVIEW),
  [CheckFlag.VALUE_LEFT_OUT]: retakeThen(Outcome.REVIEW),
  [CheckFlag.MRZ_CHECK_DIGITS_FAILED]: retakeThen(Outcome.REVIEW),
  [CheckFlag.EXPIRED]: always(Outcome.REJECT),
  [CheckFlag.SIDES_DIFFER]: retakeThen(Outcome.REVIEW),
  [CheckFlag.NAME_NOT_PRINTED]: retakeThen(Outcome.REVIEW),
  [CheckFlag.NAME_DIFFERS]: always(Outcome.REJECT),
  // The same name in another spelling, or another person's: a reviewer can tell, new photos
  // would not.
  [CheckFlag.NAME_MAY_DIFFER]: always(Outcome.REVIEW),
  [CheckFlag.NO_PORTRAIT]: retakeThen(Outcome.REVIEW),
  [CheckFlag.SELFIE_IS_DOCUMENT_PHOTO]: retakeThen(Outcome.REVIEW),
  [CheckFlag.PHOTO_HANDED_IN_BEFORE]: retakeThen(Outcome.REVIEW),
  [CheckFlag.FACE_NO_MATCH]: retakeThen(Outcome.REJECT),
  [CheckFlag.FACE_UNCERTAIN]: retakeThen(Outcome.REVIEW),
  [CheckFlag.FACE_NOT_COMPARABLE]: retakeThen(Outcome.REVIEW),
  // Says nothing against the person; it only means a match is not yet proof.
  [CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED]: always(Outcome.REVIEW),
};

// A finding is only held against a person when what it rests on is reliable. Next to one of
// the findings listed for it, it may be a mistake of the checks: a date or a name that was
// misread, or a face compared on thresholds nobody measured. Then new photos are asked for,
// and what remains goes to a reviewer instead of being rejected.
const READING_IN_DOUBT: TCheckFlag[] = [
  CheckFlag.MRZ_CHECK_DIGITS_FAILED,
  CheckFlag.VALUE_LEFT_OUT,
  CheckFlag.NOT_MACHINE_READABLE,
];
const IN_DOUBT_NEXT_TO: Partial<Record<TCheckFlag, TCheckFlag[]>> = {
  [CheckFlag.EXPIRED]: READING_IN_DOUBT,
  // Check digits do not cover the name: that it is also printed on the document is the only
  // sign that it was read right.
  [CheckFlag.NAME_DIFFERS]: [...READING_IN_DOUBT, CheckFlag.NAME_NOT_PRINTED],
  [CheckFlag.FACE_NO_MATCH]: [CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED],
};

/** What is known of one document's checks: enough to decide, nothing read from it. */
export interface IDecidedDocument {
  flags: readonly TCheckFlag[];
  reading?: { source?: string | null; mrzValid?: boolean | null };
  face?: { decision?: string; calibrated?: boolean };
}

export interface IDecision {
  outcome: TOutcome;
  /** The findings behind it. Empty for an approval, and for a clean case left to a reviewer. */
  reasons: TCheckFlag[];
}

/**
 * What one finding leads to.
 *
 * @param canRetake the person can still be asked for new photos.
 * @param wasAskedFor the last request for new photos was, among other things, about this
 *   finding. A rejection after retakes needs that: the count of requests is one for the whole
 *   case, so without it a face would be rejected the first time it does not match, when the
 *   requests before were all about a blurred document.
 */
const ruleFor = (
  flag: TCheckFlag,
  flags: readonly TCheckFlag[],
  canRetake: boolean,
  wasAskedFor: boolean,
): TOutcome => {
  const isInDoubt = (IN_DOUBT_NEXT_TO[flag] ?? []).some(other => flags.includes(other));
  const rule = isInDoubt ? retakeThen(Outcome.REVIEW) : RULES[flag] ?? always(Outcome.REVIEW);

  if (canRetake) return rule.first;

  return rule.first === Outcome.RETAKE && rule.last === Outcome.REJECT && !wasAskedFor
    ? Outcome.REVIEW
    : rule.last;
};

/** Read from a valid zone and compared with a selfie that matches, on measured thresholds. */
const isProven = ({ flags, reading, face }: IDecidedDocument) =>
  flags.length === 0 &&
  reading?.source === 'mrz' &&
  reading.mrzValid === true &&
  face?.decision === 'match' &&
  face.calibrated === true;

// The strongest outcome among the findings wins. A rejection stands whatever else was found;
// before a reviewer is asked, the person is asked for photos that may make it unnecessary.
const PRECEDENCE: TOutcome[] = [Outcome.REJECT, Outcome.RETAKE, Outcome.REVIEW];

/**
 * Decides a case from the findings of its documents.
 *
 * @param retakesSoFar how often this case was sent back for new photos automatically.
 * @param earlierReasons the findings behind the last of those requests.
 */
export const decide = (
  documents: readonly IDecidedDocument[],
  retakesSoFar: number,
  settings: IDecisionSettings,
  earlierReasons: readonly TCheckFlag[] = [],
): IDecision => {
  const review = (reasons: TCheckFlag[] = []): IDecision => ({ outcome: Outcome.REVIEW, reasons });

  if (!settings.enabled || !documents.length) return review();

  const canRetake = retakesSoFar < settings.maxRetakes;
  const findings = documents.flatMap(({ flags }) =>
    flags.map(flag => ({
      flag,
      outcome: ruleFor(flag, flags, canRetake, earlierReasons.includes(flag)),
    })),
  );

  for (const outcome of PRECEDENCE) {
    const reasons = [
      ...new Set(findings.filter(finding => finding.outcome === outcome).map(({ flag }) => flag)),
    ];

    if (reasons.length) return { outcome, reasons };
  }

  return settings.approval && documents.every(isProven)
    ? { outcome: Outcome.APPROVE, reasons: [] }
    : review();
};

// What the person is told when new photos are asked for, in words that say what to do. Shown
// on the verification page; the findings themselves are for reviewers.
const DOCUMENT_ADVICE =
  'We could not read your document. Photograph it again in good light, with the whole document in view.';
const FACE_ADVICE =
  'Your selfie did not match the photo on your document. Take it again in good light, facing the camera.';
const NEW_PHOTOS_ADVICE = 'Take new photos: earlier ones cannot be used again.';
const SIDES_ADVICE = 'Photograph the front and the back of the same document.';
// The page shows at most 300 characters of a reason; three pieces of advice stay below that.
const MAX_ADVICE = 3;

const ADVICE: Partial<Record<TCheckFlag, string>> = {
  [CheckFlag.SIDES_DIFFER]: SIDES_ADVICE,
  [CheckFlag.SELFIE_IS_DOCUMENT_PHOTO]: NEW_PHOTOS_ADVICE,
  [CheckFlag.PHOTO_HANDED_IN_BEFORE]: NEW_PHOTOS_ADVICE,
  [CheckFlag.FACE_NO_MATCH]: FACE_ADVICE,
  [CheckFlag.FACE_UNCERTAIN]: FACE_ADVICE,
  [CheckFlag.FACE_NOT_COMPARABLE]: FACE_ADVICE,
};

/** What to tell the person who is asked for new photos, for the findings behind the request. */
export const toRetakeAdvice = (reasons: readonly TCheckFlag[]) =>
  [...new Set(reasons.map(reason => ADVICE[reason] ?? DOCUMENT_ADVICE))]
    .slice(0, MAX_ADVICE)
    .join(' ');

const DECISION_STATUS = {
  [Outcome.APPROVE]: 'approved',
  [Outcome.REJECT]: 'rejected',
  [Outcome.RETAKE]: 'revision',
} as const;

export const AUTOMATIC_DECISION_COMMENT = 'Decided automatically';

/**
 * The decision as it is stored on each document of the case, in the form a reviewer's decision
 * has, so the case moves on exactly as it does after a reviewer decided. Nothing for a case
 * that is left to a reviewer.
 */
export const toDocumentDecision = ({ outcome, reasons }: IDecision) => {
  if (outcome === Outcome.REVIEW) return undefined;

  return {
    status: DECISION_STATUS[outcome],
    comment: AUTOMATIC_DECISION_COMMENT,
    ...(outcome === Outcome.REJECT && { rejectionReason: describeFlags(reasons) }),
    ...(outcome === Outcome.RETAKE && { revisionReason: toRetakeAdvice(reasons) }),
  };
};

const getStoredDecision = (identityChecks: unknown) =>
  typeof identityChecks === 'object' && identityChecks !== null
    ? (
        identityChecks as {
          automaticDecision?: { retakes?: unknown; outcome?: unknown; reasons?: unknown };
        }
      ).automaticDecision
    : undefined;

/** How often the case was sent back for new photos automatically, as stored with its checks. */
export const getRetakesSoFar = (identityChecks: unknown) => {
  const retakes = getStoredDecision(identityChecks)?.retakes;

  return typeof retakes === 'number' && Number.isInteger(retakes) && retakes > 0 ? retakes : 0;
};

/** What was decided the last time the case's checks ran, if they ran and that was stored. */
export const getEarlierOutcome = (identityChecks: unknown) =>
  getStoredDecision(identityChecks)?.outcome;

/** The findings behind the last decision, when that was a request for new photos. */
export const getEarlierRetakeReasons = (identityChecks: unknown): TCheckFlag[] => {
  const decision = getStoredDecision(identityChecks);
  const reasons = decision?.outcome === Outcome.RETAKE ? decision.reasons : undefined;

  return (Array.isArray(reasons) ? reasons : []).filter(
    (reason): reason is TCheckFlag => typeof reason === 'string',
  );
};
