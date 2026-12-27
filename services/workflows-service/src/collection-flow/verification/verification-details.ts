import { Outcome } from './checks/automatic-decision';
import {
  getEarlierChecks,
  getIdentityChecks,
  getSelfie,
  getSides,
  IDENTITY_FIELDS,
  toFindings,
  toReadValues,
} from './checks/check-results';
import { getConsent } from './consent';
import { getImportedFrom } from './import/imported-verification';
import { toReason } from './notifications/verification-notification';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// A reviewer's correction is at most this long (see reviewer-document-edit.ts); nothing read
// from a document is longer.
const MAX_VALUE_LENGTH = 128;

const toText = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_VALUE_LENGTH) : null;

const DECISION_REASON: Record<string, string | undefined> = {
  approved: undefined,
  rejected: 'rejectionReason',
  revision: 'revisionReason',
};

/** What was decided about a document, by a reviewer or by the service, and the reason given. */
const toDecision = (decision: unknown) => {
  if (!isRecord(decision) || typeof decision.status !== 'string') return null;
  if (!Object.keys(DECISION_REASON).includes(decision.status)) return null;

  const reason = DECISION_REASON[decision.status];

  return { status: decision.status, reason: reason ? toReason(decision[reason]) : null };
};

// The face comparison's answers, under names that need no knowledge of the back office.
const FACE_RESULTS = new Map([
  ['match', 'match'],
  ['no-match', 'no-match'],
  ['review', 'uncertain'],
  ['unusable', 'not-comparable'],
]);

const toFace = (face: unknown) => {
  const result = isRecord(face) ? FACE_RESULTS.get(face.decision as string) : undefined;

  if (!isRecord(face) || !result) return null;

  return {
    result,
    similarity: typeof face.similarity === 'number' ? face.similarity : null,
    // False: the thresholds behind the result are not measured yet, and it is a hint only.
    calibrated: face.calibrated === true,
  };
};

const READ_FROM = ['mrz', 'barcode'];

/**
 * Whether stored check results are about the photos a document holds now. A document the person
 * sends again keeps its id and gets new photos; until the checks have run on those, what is
 * stored still describes the photos before them.
 */
const isAboutPhotos = (
  entry: Record<string, unknown>,
  now: { front?: string; back?: string; selfie?: string },
) => {
  const checked: Record<string, unknown> = isRecord(entry.photos) ? entry.photos : {};
  // A side the document does not have is stored as nothing, or not at all.
  const isSame = (side: 'front' | 'back' | 'selfie') =>
    (checked[side] ?? null) === (now[side] ?? null);

  return isSame('front') && isSame('back') && isSame('selfie');
};

/** What the automatic checks found when they looked at the photos a document holds now. */
const toChecks = (entry: Record<string, unknown> | undefined) => {
  if (!entry) return null;

  const reading = isRecord(entry.reading) ? entry.reading : undefined;

  return {
    checkedAt: toText(entry.checkedAt),
    readFrom: READ_FROM.includes(reading?.source as string) ? (reading?.source as string) : null,
    // Null: the document has no machine-readable zone, or none was found.
    machineReadableZoneValid: reading?.mrzFound === true ? reading.mrzValid === true : null,
    findings: toFindings(entry.flags),
    face: toFace(entry.face),
  };
};

/**
 * The fields whose value is not the one read from the photos: a reviewer typed it in, changed
 * it or took it out. On a verification nobody else changes a document's fields: the person's
 * page cannot, and the product's API key writes no case unless the older integration API is
 * switched on for it (see api-key-scope.ts).
 *
 * Nothing when it is not on record what was read, and nothing for a document the checks have
 * not written to since it was handed in: it is empty then, whatever was read from it before.
 */
const toCorrectedFields = (
  properties: Record<string, unknown>,
  entry: Record<string, unknown> | undefined,
) => {
  const read = toReadValues(entry?.readValues);

  // The checks leave their findings on every document they store a result for.
  if (!read || typeof properties.automaticChecks !== 'string') return null;

  return IDENTITY_FIELDS.filter(field => toText(properties[field]) !== toText(read[field]));
};

const OUTCOMES: unknown[] = Object.values(Outcome);

const toAutomaticDecision = (identityChecks: unknown) => {
  const decision = isRecord(identityChecks) ? identityChecks.automaticDecision : undefined;

  if (!isRecord(decision) || !OUTCOMES.includes(decision.outcome)) return null;

  return {
    outcome: decision.outcome as string,
    reasons: toFindings(decision.reasons),
    decidedAt: toText(decision.decidedAt),
  };
};

/**
 * What a case holds about the person, for the product's backend: their consent, what was read
 * from each identity document, as corrected by a reviewer and with the corrected fields named,
 * what was decided about it, and what the checks found. The photos are not part of it.
 *
 * The values are what the case holds now, whatever its status: only an approved verification
 * says they belong to the person who handed them in.
 *
 * A verification taken over from the provider that verified the person before names that
 * provider and its reference in `importedFrom`. Its decision is the provider's: this service
 * did not look at its photos, so its documents have no `checks`.
 */
export const toVerificationDetails = (context: unknown) => {
  const identityChecks = getIdentityChecks(context);
  const checks = getEarlierChecks(identityChecks);
  const all = (
    isRecord(context) && Array.isArray(context.documents) ? context.documents : []
  ).filter(isRecord);
  const selfie = getSelfie(all);
  const documents = all
    .map(document => ({ document, sides: getSides(document) }))
    // An entry with the selfie alone, or with no photo, is not an identity document.
    .filter(({ sides }) => sides.front || sides.back)
    .map(({ document, sides }) => {
      const properties = isRecord(document.properties) ? document.properties : {};
      const stored = typeof document.id === 'string' ? checks.get(document.id) : undefined;
      const entry = stored && isAboutPhotos(stored, { ...sides, selfie }) ? stored : undefined;

      return {
        type: toText(document.category) ?? 'document',
        ...(Object.fromEntries(
          IDENTITY_FIELDS.map(field => [field, toText(properties[field])]),
        ) as Record<(typeof IDENTITY_FIELDS)[number], string | null>),
        correctedByReviewer: toCorrectedFields(properties, entry),
        decision: toDecision(document.decision),
        checks: toChecks(entry),
      };
    });

  return {
    consent: getConsent(context) ?? null,
    importedFrom: getImportedFrom(context),
    // What was decided about photos that have been replaced since says nothing about these.
    automaticDecision: documents.every(document => document.checks)
      ? toAutomaticDecision(identityChecks)
      : null,
    documents,
  };
};
