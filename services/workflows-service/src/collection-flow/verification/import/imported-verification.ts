import * as FileType from 'file-type';
import { isEmail } from 'class-validator';

import { FILE_MAX_SIZE_IN_BYTE } from '@/storage/file-filter';

import { IDENTITY_FIELDS, isIdentityValue, type TIdentityField } from '../checks/check-results';
import { USER_ID_PATTERN } from '../create-verification.dto';
import { DOCUMENT_KINDS } from '../kyc-link-workflow-definition';
import { toReason } from '../notifications/verification-notification';

/**
 * A verification another provider decided before this service took over, as `kyc-import` reads
 * it: one JSON object per line, photos included as base64.
 *
 * It becomes a finished case: approved or rejected as the provider decided, with the provider
 * and its reference kept in the case. Nothing here checks the photos again; the case says so
 * where a reviewer and the product's server look.
 */
export const IMPORT_FORMAT_VERSION = 1;

export const ImportDecision = {
  APPROVED: 'approved',
  REJECTED: 'rejected',
} as const;

type TImportDecision = (typeof ImportDecision)[keyof typeof ImportDecision];

export const PHOTO_SIDES = ['front', 'back', 'selfie'] as const;

export type TPhotoSide = (typeof PHOTO_SIDES)[number];

export interface IImportedFile {
  content: Buffer;
  mimeType: string;
  extension: string;
}

export interface IImportedVerification {
  provider: string;
  reference: string;
  userId: string;
  decision: TImportDecision;
  decidedAt: Date;
  rejectionReason: string | null;
  email?: string;
  documentKind: string;
  properties: Partial<Record<TIdentityField, string>>;
  faceMatched?: boolean;
  photos: Array<IImportedFile & { side: TPhotoSide }>;
  /** The provider's own records of the verification: kept with the case, shown nowhere. */
  attachments: Array<IImportedFile & { name: string }>;
}

/** Says which field of a record is wrong, never what it holds. */
export class ImportError extends Error {}

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
// An id of letters and digits: it is written to the report, which is CSV, and looked up in the
// database. No comma or quote, and nothing a spreadsheet would take for a formula.
const REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,249}$/;
const ATTACHMENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_SIZE_IN_BYTE = 25 * 1024 * 1024;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const PHOTO_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const ATTACHMENT_TYPES: Record<string, string> = {
  ...PHOTO_TYPES,
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isAddress = (value: string) => {
  try {
    return Boolean(new URL(value));
  } catch {
    return false;
  }
};

const isPhotoSide = (value: string): value is TPhotoSide =>
  (PHOTO_SIDES as readonly string[]).includes(value);

const fromBase64 = (value: unknown, name: string, maxSize: number) => {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length % 4 !== 0 ||
    !BASE64_PATTERN.test(value)
  ) {
    throw new ImportError(`${name} is not base64`);
  }

  const content = Buffer.from(value, 'base64');

  if (!content.length || content.length > maxSize) {
    throw new ImportError(`${name} is empty or over ${Math.floor(maxSize / (1024 * 1024))} MB`);
  }

  return content;
};

/** A file with its type worked out from its content, as an upload's is (see uploaded-file.ts). */
const toFile = async (
  content: Buffer,
  types: Record<string, string>,
  name: string,
): Promise<IImportedFile> => {
  const detected = await FileType.fromBuffer(content).catch(() => undefined);
  const extension = detected && types[detected.mime];

  if (!detected || !extension) {
    throw new ImportError(`${name} is not a file of a kind that is taken`);
  }

  return { content, mimeType: detected.mime, extension };
};

/** JSON has no signature to detect it by: it is one if it parses. */
const toJsonFile = (content: Buffer, name: string): IImportedFile => {
  try {
    JSON.parse(content.toString('utf8'));
  } catch {
    throw new ImportError(`${name} does not hold JSON`);
  }

  return { content, mimeType: 'application/json', extension: 'json' };
};

const toProperties = (value: unknown) => {
  if (value === undefined) return {};

  if (!isRecord(value)) throw new ImportError('properties is not an object');

  const unknownField = Object.keys(value).find(
    field => !(IDENTITY_FIELDS as string[]).includes(field),
  );

  if (unknownField) throw new ImportError(`properties has an unknown field`);

  for (const field of IDENTITY_FIELDS) {
    if (value[field] !== undefined && !isIdentityValue(field, value[field])) {
      throw new ImportError(`properties.${field} does not have the form of one`);
    }
  }

  return value as Partial<Record<TIdentityField, string>>;
};

// A moment with its time zone, such as 2026-07-14T09:30:00Z. Anything looser is read by
// JavaScript in ways that differ: by the server's own zone, or as another day.
const MOMENT_PATTERN = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

const toDecidedAt = (value: unknown) => {
  const day = typeof value === 'string' ? MOMENT_PATTERN.exec(value)?.[1] : undefined;
  // A day that exists: 2026-02-31 would be read as the third of March.
  const isDay =
    day !== undefined &&
    !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) &&
    new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
  const decidedAt = isDay ? new Date(value as string) : new Date(Number.NaN);

  // A minute of leeway for a clock that runs behind the one the record was made with.
  if (
    Number.isNaN(decidedAt.getTime()) ||
    decidedAt.getUTCFullYear() < 2000 ||
    decidedAt.getTime() > Date.now() + 60 * 1000
  ) {
    throw new ImportError('decidedAt is not a moment in the past');
  }

  return decidedAt;
};

/** One line of an import, checked. Throws an ImportError that names the field at fault. */
export const toImportedVerification = async (line: string): Promise<IImportedVerification> => {
  let raw: unknown;

  try {
    raw = JSON.parse(line);
  } catch {
    throw new ImportError('the line is not JSON');
  }

  if (!isRecord(raw)) throw new ImportError('the line is not an object');

  if (raw.formatVersion !== IMPORT_FORMAT_VERSION) {
    throw new ImportError(`formatVersion is not ${IMPORT_FORMAT_VERSION}`);
  }

  const { provider, reference, userId, decision, documentKind, email, faceMatched } = raw;

  if (typeof provider !== 'string' || !PROVIDER_PATTERN.test(provider)) {
    throw new ImportError('provider is not a short lower-case name');
  }

  if (typeof reference !== 'string' || !REFERENCE_PATTERN.test(reference)) {
    throw new ImportError('reference is missing or holds spaces');
  }

  if (typeof userId !== 'string' || !USER_ID_PATTERN.test(userId)) {
    throw new ImportError('userId is not an id as the product gives them');
  }

  if (decision !== ImportDecision.APPROVED && decision !== ImportDecision.REJECTED) {
    throw new ImportError('decision is neither approved nor rejected');
  }

  if (typeof documentKind !== 'string' || !DOCUMENT_KINDS.includes(documentKind)) {
    throw new ImportError(`documentKind is not one of ${DOCUMENT_KINDS.join(', ')}`);
  }

  if (email !== undefined && (typeof email !== 'string' || email.length > 254 || !isEmail(email))) {
    throw new ImportError('email is not an address');
  }

  if (faceMatched !== undefined && typeof faceMatched !== 'boolean') {
    throw new ImportError('faceMatched is not true or false');
  }

  const rejectionReason = toReason(raw.rejectionReason);

  if (decision === ImportDecision.REJECTED && !rejectionReason) {
    throw new ImportError('a rejected verification needs a rejectionReason');
  }

  // A reviewer's own words elsewhere; here they come from outside, and the back office shows
  // a text that is an address as a link.
  if (rejectionReason && (/[<>]/.test(rejectionReason) || isAddress(rejectionReason))) {
    throw new ImportError('rejectionReason is an address or holds markup');
  }

  if (!isRecord(raw.photos) || Object.keys(raw.photos).some(side => !isPhotoSide(side))) {
    throw new ImportError('photos holds something other than front, back and selfie');
  }

  const photos: IImportedVerification['photos'] = [];

  for (const side of PHOTO_SIDES) {
    if (raw.photos[side] === undefined) continue;

    const content = fromBase64(raw.photos[side], `photos.${side}`, FILE_MAX_SIZE_IN_BYTE);

    photos.push({
      side,
      ...(await toFile(content, PHOTO_TYPES, `photos.${side}`)),
    });
  }

  if (!photos.length) throw new ImportError('a verification without a photo is not taken');

  const given = raw.attachments ?? [];

  if (!Array.isArray(given) || given.length > MAX_ATTACHMENTS) {
    throw new ImportError(`attachments is not a list of at most ${MAX_ATTACHMENTS}`);
  }

  const attachments: IImportedVerification['attachments'] = [];

  for (const [index, entry] of given.entries()) {
    const label = `attachments[${index}]`;

    if (!isRecord(entry) || typeof entry.name !== 'string') {
      throw new ImportError(`${label} has no name`);
    }

    const { name } = entry;

    if (!ATTACHMENT_NAME_PATTERN.test(name) || attachments.some(other => other.name === name)) {
      throw new ImportError(`${label} has a name that is not plain, or is there twice`);
    }

    const content = fromBase64(entry.content, label, MAX_ATTACHMENT_SIZE_IN_BYTE);
    const file = name.toLowerCase().endsWith('.json')
      ? toJsonFile(content, label)
      : await toFile(content, ATTACHMENT_TYPES, label);

    attachments.push({ name, ...file });
  }

  return {
    provider,
    reference,
    userId,
    decision,
    decidedAt: toDecidedAt(raw.decidedAt),
    rejectionReason: decision === ImportDecision.REJECTED ? rejectionReason : null,
    ...(email !== undefined && { email }),
    documentKind,
    properties: toProperties(raw.properties),
    ...(faceMatched !== undefined && { faceMatched }),
    photos,
    attachments,
  };
};

const day = (date: Date) => date.toISOString().slice(0, 10);

/**
 * What a reviewer reads in the place of the automatic checks' findings. Plain words only: the
 * back office shows this text as it is.
 */
export const describeImport = (
  {
    provider,
    decision,
    decidedAt,
  }: Pick<IImportedVerification, 'provider' | 'decision' | 'decidedAt'>,
  importedAt: Date,
) =>
  `Not checked by this service. ${
    decision === ImportDecision.APPROVED ? 'Approved' : 'Rejected'
  } by ` + `${provider} on ${day(decidedAt)} and imported on ${day(importedAt)}`;

/**
 * The record as the one document of a case, in the form the verification page's documents have
 * (see submitted-documents.ts), with the provider's decision on it. `fileIds` are the stored
 * photos, by side.
 */
export const toImportedDocument = (
  record: IImportedVerification,
  fileIds: Partial<Record<TPhotoSide, string>>,
  importedAt: Date,
) => ({
  id: `${record.documentKind}~${record.documentKind}`,
  category: record.documentKind,
  type: record.documentKind,
  // The one the workflow's documentsSchema names; the country itself is a property.
  issuer: { country: 'ZZ' },
  issuingVersion: 1,
  version: 1,
  properties: {
    ...record.properties,
    ...(record.faceMatched !== undefined && {
      isFaceMatching: record.faceMatched,
    }),
    automaticChecks: describeImport(record, importedAt),
  },
  metadata: {},
  pages: PHOTO_SIDES.filter(side => fileIds[side]).map(side => ({
    ballerineFileId: fileIds[side] as string,
    metadata: { side },
  })),
  decision:
    record.decision === ImportDecision.APPROVED
      ? { status: ImportDecision.APPROVED }
      : {
          status: ImportDecision.REJECTED,
          rejectionReason: record.rejectionReason,
        },
});

/** Where a case keeps where it came from: context.metadata.importedFrom. */
export const IMPORTED_FROM_FIELD = 'importedFrom';

export const toImportedFrom = (record: IImportedVerification, importedAt: Date) => ({
  provider: record.provider,
  reference: record.reference,
  decision: record.decision,
  ...(record.rejectionReason && { reason: record.rejectionReason }),
  decidedAt: record.decidedAt.toISOString(),
  importedAt: importedAt.toISOString(),
});

/** Where an imported case came from, or null for one this service decided itself. */
export const getImportedFrom = (context: unknown) => {
  const metadata = isRecord(context) ? context.metadata : undefined;
  const importedFrom = isRecord(metadata) ? metadata[IMPORTED_FROM_FIELD] : undefined;

  if (
    !isRecord(importedFrom) ||
    typeof importedFrom.provider !== 'string' ||
    !PROVIDER_PATTERN.test(importedFrom.provider) ||
    typeof importedFrom.reference !== 'string' ||
    !REFERENCE_PATTERN.test(importedFrom.reference)
  ) {
    return null;
  }

  const toMoment = (value: unknown) =>
    typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;

  return {
    provider: importedFrom.provider,
    reference: importedFrom.reference,
    // The provider's decision and its reason, also where the case holds no photo of a document
    // to carry them.
    decision:
      importedFrom.decision === ImportDecision.APPROVED ||
      importedFrom.decision === ImportDecision.REJECTED
        ? importedFrom.decision
        : null,
    reason: toReason(importedFrom.reason),
    decidedAt: toMoment(importedFrom.decidedAt),
    importedAt: toMoment(importedFrom.importedAt),
  };
};
