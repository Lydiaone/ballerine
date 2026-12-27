import type { IDocumentReading, IFaceMatch, TFaceDecision } from './verification-service.client';

/**
 * What a reviewer, and later the decision rules, should look at before trusting a document.
 * A case without flags is one where every automatic check ran and found nothing.
 */
export const CheckFlag = {
  /** The checks could not run: the service is not set up, did not answer, or failed. */
  CHECKS_NOT_RUN: 'automatic-checks-not-run',
  /** The service will not take a photo of this document: not an image, or too large. */
  PHOTO_NOT_USABLE: 'photo-not-usable',
  /** The case has no photo of the document's front, or no selfie, to check. */
  PHOTO_MISSING: 'photo-missing',
  /** Neither a machine-readable zone nor a barcode gave identity data. */
  NOT_MACHINE_READABLE: 'document-not-machine-readable',
  /**
   * The data comes from a barcode alone. Anyone can print a barcode with any content, and
   * nothing compared it with the rest of the document.
   */
  IDENTITY_FROM_BARCODE: 'identity-read-from-barcode-only',
  /** Something that was read does not look like a name, number, date or country. */
  VALUE_LEFT_OUT: 'read-value-left-out',
  MRZ_CHECK_DIGITS_FAILED: 'mrz-check-digits-failed',
  EXPIRED: 'document-expired',
  SIDES_DIFFER: 'document-sides-differ',
  NAME_NOT_PRINTED: 'name-not-found-in-printed-text',
  /** Nothing of the name the product gave for the person is in the document's zone. */
  NAME_DIFFERS: 'name-differs-from-the-one-given',
  /**
   * Part of the name the product gave is in the document's zone; part is not, or is spelled
   * differently.
   */
  NAME_MAY_DIFFER: 'name-may-differ-from-the-one-given',
  NO_PORTRAIT: 'no-portrait-on-document',
  /** The selfie is the very file that was sent as a photo of the document. */
  SELFIE_IS_DOCUMENT_PHOTO: 'selfie-same-as-document-photo',
  /**
   * A photo is the very file handed in before, when a reviewer then asked for new photos.
   * Only an identical file is noticed: the same picture saved again is not.
   */
  PHOTO_HANDED_IN_BEFORE: 'photo-same-as-earlier-hand-in',
  FACE_NO_MATCH: 'face-does-not-match',
  /** The comparison is neither a clear match nor a clear mismatch. */
  FACE_UNCERTAIN: 'face-match-uncertain',
  /** No comparison was possible, for example no face in the selfie. */
  FACE_NOT_COMPARABLE: 'face-not-comparable',
  /**
   * The thresholds behind "match" have not been measured on real selfie and document pairs.
   * Until they are, a match must not approve anyone without a reviewer.
   */
  FACE_THRESHOLDS_NOT_CALIBRATED: 'face-thresholds-not-calibrated',
} as const;

export type TCheckFlag = (typeof CheckFlag)[keyof typeof CheckFlag];

// How a flag reads to a reviewer, next to the document it is about.
const FLAG_TEXT: Record<TCheckFlag, string> = {
  [CheckFlag.CHECKS_NOT_RUN]: 'The automatic checks did not run',
  [CheckFlag.PHOTO_NOT_USABLE]: 'A photo could not be used',
  [CheckFlag.PHOTO_MISSING]: 'A photo is missing',
  [CheckFlag.NOT_MACHINE_READABLE]: 'No machine-readable zone or barcode could be read',
  [CheckFlag.IDENTITY_FROM_BARCODE]:
    'The data was read from a barcode only and not compared with the rest of the document',
  [CheckFlag.VALUE_LEFT_OUT]: 'A value that was read does not look right and was left out',
  [CheckFlag.MRZ_CHECK_DIGITS_FAILED]: 'The check digits of the machine-readable zone are wrong',
  [CheckFlag.EXPIRED]: 'The document has expired',
  [CheckFlag.SIDES_DIFFER]: 'Front and back do not belong together',
  [CheckFlag.NAME_NOT_PRINTED]: 'The name that was read is not in the printed text',
  [CheckFlag.NAME_DIFFERS]:
    'The name on the document is not the name the product gave for this person',
  [CheckFlag.NAME_MAY_DIFFER]:
    'The name on the document is not quite the name the product gave for this person',
  [CheckFlag.NO_PORTRAIT]: 'No portrait was found on the document',
  [CheckFlag.SELFIE_IS_DOCUMENT_PHOTO]: 'The selfie is the same file as a photo of the document',
  [CheckFlag.PHOTO_HANDED_IN_BEFORE]:
    'A photo is the same file as one handed in before new photos were asked for',
  [CheckFlag.FACE_NO_MATCH]: 'The selfie does not match the portrait',
  [CheckFlag.FACE_UNCERTAIN]: 'The selfie may not match the portrait',
  [CheckFlag.FACE_NOT_COMPARABLE]: 'The selfie could not be compared with the portrait',
  [CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED]:
    'The face comparison is not calibrated yet, so its result is a hint only',
};

const NO_FINDINGS_TEXT = 'Nothing found';

/**
 * Stored flags with what each means, for a reader outside the back office. A code this version
 * does not know is left out.
 */
export const toFindings = (flags: unknown) =>
  (Array.isArray(flags) ? flags : [])
    .filter((flag): flag is TCheckFlag => (Object.values(CheckFlag) as unknown[]).includes(flag))
    .map(flag => ({ code: flag, description: FLAG_TEXT[flag] }));

/** The flags of a document as one line a reviewer reads in the back office. */
export const describeFlags = (flags: readonly TCheckFlag[]) =>
  flags.length ? flags.map(flag => FLAG_TEXT[flag]).join('; ') : NO_FINDINGS_TEXT;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Where a case keeps the results of its checks, under `pluginsOutput` in its context. */
export const IDENTITY_CHECKS_OUTPUT = 'identityChecks';

export const getIdentityChecks = (context: unknown) =>
  isRecord(context) && isRecord(context.pluginsOutput)
    ? context.pluginsOutput[IDENTITY_CHECKS_OUTPUT]
    : undefined;

// What is read from a document is text its holder chose: a barcode can say anything. It is
// shown to reviewers, so only values that look like what they claim to be are kept. A value
// such as "javascript:..." would otherwise appear in the back office as a link.
const VALUE_PATTERNS = {
  firstName: /^[\p{L}\p{M}][\p{L}\p{M}' .-]{0,63}$/u,
  lastName: /^[\p{L}\p{M}][\p{L}\p{M}' .-]{0,63}$/u,
  documentNumber: /^[A-Za-z0-9][A-Za-z0-9 -]{0,31}$/,
  dateOfBirth: /^\d{4}-\d{2}-\d{2}$/,
  expirationDate: /^\d{4}-\d{2}-\d{2}$/,
  nationality: /^[A-Z]{1,3}$/,
  issuingCountry: /^[A-Z]{1,3}$/,
  sex: /^[A-Za-z]{1,12}$/,
} as const;

export type TIdentityField = keyof typeof VALUE_PATTERNS;

/** The fields of a document that say who holds it and which document it is. */
export const IDENTITY_FIELDS = Object.keys(VALUE_PATTERNS) as TIdentityField[];

const DATE_FIELDS: TIdentityField[] = ['dateOfBirth', 'expirationDate'];

/** A day that exists: 2030-02-31 has the form of a date and is none. */
const isCalendarDate = (value: string) => {
  const date = new Date(`${value}T00:00:00.000Z`);

  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

/** Whether a value has the form of the field it is offered for. */
export const isIdentityValue = (field: TIdentityField, value: unknown): value is string =>
  typeof value === 'string' &&
  VALUE_PATTERNS[field].test(value) &&
  (!DATE_FIELDS.includes(field) || isCalendarDate(value));

/**
 * The identity data of a reading under the names the back office uses, and the fields that
 * were left out because their value does not look like one. Nothing is taken from a document
 * that is not machine readable.
 */
export const readIdentity = (reading: IDocumentReading) => {
  const identity = reading.identity.source ? reading.identity : undefined;
  const read: Record<TIdentityField, unknown> = {
    firstName: identity?.givenNames,
    lastName: identity?.surname,
    documentNumber: identity?.documentNumber,
    dateOfBirth: identity?.birthDate,
    expirationDate: identity?.expiryDate,
    nationality: identity?.nationality,
    issuingCountry: identity?.issuingCountry,
    sex: identity?.sex,
  };
  const fields = Object.keys(read) as TIdentityField[];
  const isRead = (field: TIdentityField) => read[field] !== null && read[field] !== undefined;
  const isPlausible = (field: TIdentityField) => isIdentityValue(field, read[field]);

  return {
    values: Object.fromEntries(
      fields.filter(isPlausible).map(field => [field, read[field]]),
    ) as Partial<Record<TIdentityField, string>>,
    leftOut: fields.filter(field => isRead(field) && !isPlausible(field)),
  };
};

export type TIdentityValues = ReturnType<typeof readIdentity>['values'];

/**
 * Stored values that were read from a document: its identity fields that hold a text. Nothing
 * for a result stored before the values were kept with it.
 */
export const toReadValues = (stored: unknown): TIdentityValues | undefined =>
  isRecord(stored)
    ? Object.fromEntries(
        IDENTITY_FIELDS.filter(field => typeof stored[field] === 'string').map(field => [
          field,
          stored[field],
        ]),
      )
    : undefined;

/**
 * What is kept of a document reading: where the data came from and the outcome of each check,
 * without the printed text and barcode contents the service also returns. Those repeat what
 * the photo shows and nothing here needs them.
 */
export const toReadingSummary = (reading: IDocumentReading) => ({
  source: reading.identity.source,
  mrzFound: reading.mrz.found,
  mrzValid: reading.mrz.valid,
  checks: reading.checks.map(({ name, result }) => ({ name, result })),
  leftOut: readIdentity(reading).leftOut as string[],
});

export type TReadingSummary = ReturnType<typeof toReadingSummary>;

export const toFaceSummary = (face: IFaceMatch) => ({
  decision: face.decision,
  similarity: face.similarity,
  issues: face.issues,
  calibrated: face.thresholds.calibrated,
  model: face.model,
});

export type TFaceSummary = ReturnType<typeof toFaceSummary>;

// A check of the document reading that failed, by the name the service gives it.
const FLAG_BY_FAILED_CHECK: Record<string, TCheckFlag> = {
  'mrz-check-digits': CheckFlag.MRZ_CHECK_DIGITS_FAILED,
  'not-expired': CheckFlag.EXPIRED,
  'sides-belong-together': CheckFlag.SIDES_DIFFER,
  'name-printed-on-document': CheckFlag.NAME_NOT_PRINTED,
  'portrait-found': CheckFlag.NO_PORTRAIT,
};

const FLAG_BY_FACE_DECISION: Partial<Record<TFaceDecision, TCheckFlag>> = {
  'no-match': CheckFlag.FACE_NO_MATCH,
  review: CheckFlag.FACE_UNCERTAIN,
  unusable: CheckFlag.FACE_NOT_COMPARABLE,
};

const getReadingFlags = (reading: TReadingSummary): TCheckFlag[] => [
  ...(reading.source ? [] : [CheckFlag.NOT_MACHINE_READABLE]),
  ...(reading.source === 'barcode' ? [CheckFlag.IDENTITY_FROM_BARCODE] : []),
  ...(reading.leftOut.length ? [CheckFlag.VALUE_LEFT_OUT] : []),
  ...reading.checks
    .filter(check => check.result === 'fail')
    .map(check => FLAG_BY_FAILED_CHECK[check.name])
    .filter((flag): flag is TCheckFlag => Boolean(flag)),
];

const getFaceFlags = (face: TFaceSummary): TCheckFlag[] => {
  const flag = FLAG_BY_FACE_DECISION[face.decision];

  return [
    ...(flag ? [flag] : []),
    // Only said about a comparison that took place.
    ...(face.decision !== 'unusable' && !face.calibrated
      ? [CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED]
      : []),
  ];
};

/**
 * The fields of a document that a reviewer sees in the back office, filled from what was read.
 * Fields that could not be read are left out, not stored empty: a reviewer should see a gap,
 * not a blank that looks like a reading. The same goes for a face comparison without a clear
 * answer: it is neither a match nor a mismatch, and the flags say which.
 */
export const toDocumentProperties = (identity?: TIdentityValues, face?: TFaceSummary) => ({
  ...identity,
  ...(face &&
    (face.decision === 'match' || face.decision === 'no-match') && {
      isFaceMatching: face.decision === 'match',
    }),
});

/** The files a check looked at. A result holds only for exactly these. */
export interface ICheckedPhotos {
  front?: string;
  back?: string;
  selfie?: string;
}

// How many fingerprints of photos handed in earlier are kept per document.
const MAX_EARLIER_HASHES = 30;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

const toHashes = (value: unknown): string[] =>
  (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []).filter(
    (hash): hash is string => typeof hash === 'string' && HASH_PATTERN.test(hash),
  );

/** What is kept of the checks of one document. */
export const toDocumentCheck = ({
  photos,
  hashes,
  earlierHashes = [],
  reading,
  readValues,
  face,
  flags = [],
  problem,
}: {
  photos: ICheckedPhotos;
  /** SHA-256 of the content of each photo that was checked, by side. */
  hashes?: Partial<Record<keyof ICheckedPhotos, string>>;
  /** Of the photos handed in before these, as far as they are known. */
  earlierHashes?: string[];
  reading?: TReadingSummary;
  /**
   * The identity data read from these photos; empty when nothing was read. The document's fields
   * start out as these and a reviewer can correct them: kept, the two can be told apart. Left
   * out when it is not known what was read.
   */
  readValues?: TIdentityValues;
  face?: TFaceSummary;
  flags?: TCheckFlag[];
  /** Why the service refused a photo, in its words: the field and the problem, nothing else. */
  problem?: string;
}) => ({
  flags: [
    ...new Set([
      ...flags,
      ...(reading ? getReadingFlags(reading) : []),
      ...(face ? getFaceFlags(face) : []),
    ]),
  ],
  photos,
  ...(hashes && { hashes }),
  ...(earlierHashes.length > 0 && {
    earlierHashes: [...new Set(earlierHashes)].slice(-MAX_EARLIER_HASHES),
  }),
  ...(reading && { reading }),
  ...(readValues && { readValues }),
  ...(face && { face }),
  ...(problem && { problem }),
});

export type TDocumentCheck = ReturnType<typeof toDocumentCheck>;

/**
 * `all`: read the document and compare its portrait with the selfie.
 * `face`: only compare again. For a document a reviewer has decided on, whose photos cannot
 * change any more, after the selfie was replaced: what was said about the old selfie must not
 * stand for the new one.
 */
export type TCheckScope = 'all' | 'face';

export interface IDocumentPhotos {
  documentId: string;
  scope: TCheckScope;
  /** File ids, as far as the case has them. */
  front?: string;
  back?: string;
  /** For scope `face`: what was read when the document was checked in full. */
  earlierReading?: TReadingSummary;
  /**
   * For scope `face`, when the document was never read: why not. Left out, a document that
   * went unchecked would read "Nothing found" after a second look at its portrait alone.
   */
  earlierFlags?: TCheckFlag[];
  /** For scope `all`: SHA-256 of the photos handed in before for this document, if any. */
  earlierHashes?: string[];
  /** For scope `all`: the files the last check looked at. A photo kept from then is no repeat. */
  earlierFileIds?: string[];
  /**
   * What the document's values were read as, should this run not read it: empty for a document
   * the checks have not written to yet, left out when it is not on record.
   */
  earlierReadValues?: TIdentityValues;
}

const SELFIE_SIDE = 'selfie';
const BACK_SIDE = 'back';

const getPages = (document: Record<string, unknown>) =>
  (Array.isArray(document.pages) ? document.pages : [])
    .filter(
      (page): page is Record<string, unknown> & { ballerineFileId: string } =>
        isRecord(page) && typeof page.ballerineFileId === 'string',
    )
    .map(page => ({
      fileId: page.ballerineFileId,
      side: isRecord(page.metadata) ? page.metadata.side : undefined,
    }));

/**
 * The photos of a document that are checked: one of its front and one of its back. Further
 * pages, which the verification page does not send, are not looked at.
 */
export const getSides = (document: Record<string, unknown>) => {
  const pages = getPages(document).filter(page => page.side !== SELFIE_SIDE);

  return {
    front: pages.find(page => page.side !== BACK_SIDE)?.fileId,
    back: pages.find(page => page.side === BACK_SIDE)?.fileId,
  };
};

/** The selfie of a case, whichever of its documents holds it. */
export const getSelfie = (documents: Array<Record<string, unknown>>) =>
  documents.flatMap(getPages).find(page => page.side === SELFIE_SIDE)?.fileId;

/** A reviewer or the automatic decision approved or rejected the document. */
export const hasFinalDecision = (document: Record<string, unknown>) =>
  isRecord(document.decision) &&
  ['approved', 'rejected'].includes(document.decision.status as string);

/** The results stored for a case earlier, by document. Anything else in their place is ignored. */
export const getEarlierChecks = (identityChecks: unknown) => {
  const entries = isRecord(identityChecks) ? identityChecks.documents : undefined;

  return new Map(
    (Array.isArray(entries) ? entries : [])
      .filter(
        (entry): entry is Record<string, unknown> & { documentId: string } =>
          isRecord(entry) && typeof entry.documentId === 'string',
      )
      .map(entry => [entry.documentId, entry]),
  );
};

// Flags that say a document was not read at all.
const UNREAD_FLAGS: TCheckFlag[] = [CheckFlag.CHECKS_NOT_RUN, CheckFlag.PHOTO_NOT_USABLE];

const toEarlierFlags = (entry: Record<string, unknown> | undefined) => {
  const stored = entry?.flags;
  const flags = (Array.isArray(stored) ? stored : []).filter((flag): flag is TCheckFlag =>
    UNREAD_FLAGS.includes(flag as TCheckFlag),
  );

  return flags.length ? flags : [CheckFlag.CHECKS_NOT_RUN];
};

/**
 * What the values of a document were read as, for a run that does not read it.
 *
 * A document the checks have not written to was handed in, or handed in again, since anything
 * was read: nothing was. The checks leave their findings on every document they store a result
 * for, and a new hand-in takes them away with everything else. Any other document got its
 * values from the check of the photos it still holds, if that check kept what it read: also one
 * a reviewer has since emptied, whose values are still what was read. Otherwise it is not
 * known, and nothing is made up.
 */
const toEarlierReadValues = (
  document: Record<string, unknown>,
  entry: Record<string, unknown> | undefined,
  sides: { front?: string; back?: string },
): TIdentityValues | undefined => {
  const properties: Record<string, unknown> = isRecord(document.properties)
    ? document.properties
    : {};

  if (typeof properties.automaticChecks !== 'string') return {};

  const checked: Record<string, unknown> = isRecord(entry?.photos) ? entry!.photos : {};
  const isSame = (side: 'front' | 'back') => (checked[side] ?? null) === (sides[side] ?? null);

  return isSame('front') && isSame('back') ? toReadValues(entry?.readValues) : undefined;
};

const toEarlierReading = (entry: Record<string, unknown> | undefined) => {
  const reading = entry?.reading;

  return isRecord(reading) && Array.isArray(reading.checks) && Array.isArray(reading.leftOut)
    ? (reading as TReadingSummary)
    : undefined;
};

/**
 * Which stored photos of a case are to be checked, going by the side the verification page
 * noted on each page.
 *
 * A document a reviewer approved or rejected is not read again: its photos have not changed
 * since. Its portrait is compared again if the selfie is not the one it was last compared with.
 */
export const getPhotosToCheck = (documents: unknown, identityChecks?: unknown) => {
  const all = (Array.isArray(documents) ? documents : []).filter(isRecord);
  const earlier = getEarlierChecks(identityChecks);
  const selfie = getSelfie(all);
  const toCheck = all
    .filter(
      (document): document is Record<string, unknown> & { id: string } =>
        typeof document.id === 'string',
    )
    .map((document): IDocumentPhotos | undefined => {
      const photos = { documentId: document.id, ...getSides(document) };

      // A document that holds the selfie alone is not an identity document.
      if (!photos.front && !photos.back) return undefined;

      const entry = earlier.get(document.id);
      const earlierReadValues = toEarlierReadValues(document, entry, photos);

      if (!hasFinalDecision(document)) {
        const earlierHashes = [...toHashes(entry?.earlierHashes), ...toHashes(entry?.hashes)];
        const earlierFileIds = (isRecord(entry?.photos) ? Object.values(entry!.photos) : []).filter(
          (fileId): fileId is string => typeof fileId === 'string',
        );

        return {
          ...photos,
          scope: 'all',
          ...(earlierHashes.length > 0 && { earlierHashes, earlierFileIds }),
          ...(earlierReadValues && { earlierReadValues }),
        };
      }

      const earlierPhotos = entry?.photos;
      const comparedWith = isRecord(earlierPhotos) ? earlierPhotos.selfie : undefined;

      if (!selfie || comparedWith === selfie) return undefined;

      const earlierReading = toEarlierReading(entry);

      return {
        ...photos,
        scope: 'face',
        earlierReading,
        ...(!earlierReading && { earlierFlags: toEarlierFlags(entry) }),
        ...(earlierReadValues && { earlierReadValues }),
      };
    })
    .filter((photos): photos is IDocumentPhotos => Boolean(photos));

  return { selfie, documents: toCheck };
};

export type TPhotosToCheck = ReturnType<typeof getPhotosToCheck>;

/** Whether two looks at a case found the same photos to check. */
export const isSamePhotos = (first: TPhotosToCheck, second: TPhotosToCheck) => {
  const key = ({ selfie, documents }: TPhotosToCheck) =>
    JSON.stringify([
      selfie ?? null,
      documents.map(({ documentId, scope, front, back }) => [
        documentId,
        scope,
        front ?? null,
        back ?? null,
      ]),
    ]);

  return key(first) === key(second);
};
