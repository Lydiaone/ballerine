import { BadRequestException, ConflictException } from '@nestjs/common';

const MAX_DOCUMENTS = 10;
const MAX_CASE_DOCUMENTS = 20;
// Lower-case names such as id_card. The @ part is a suffix the verification page may add.
const KIND_PATTERN = /^[a-z0-9_-]{1,64}(@[a-z0-9]{1,16})?$/;
const MAX_PAGES = 10;
const MAX_METADATA_ENTRIES = 20;
const MAX_TEXT_LENGTH = 128;

const DOCUMENT_FIELDS = [
  'id',
  'category',
  'type',
  'issuer',
  'issuingVersion',
  'version',
  'properties',
  'metadata',
  'pages',
];
const PAGE_FIELDS = ['ballerineFileId', 'metadata'];

const invalid = (reason: string) => new BadRequestException(`Invalid documents: ${reason}`);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !value || value.length > MAX_TEXT_LENGTH) {
    throw invalid(`${name} must be a text of at most ${MAX_TEXT_LENGTH} characters.`);
  }

  return value;
};

// A category or type. The two make up a document's id, so they are held to one spelling: no
// "/" that would let two different pairs give the same id, no capitals or spaces that would
// let the same document be added again under another id.
const kind = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !KIND_PATTERN.test(value)) {
    throw invalid(`${name} must be a lower-case name such as id_card.`);
  }

  return value;
};

const wholeNumber = (value: unknown, name: string) => {
  if (value === undefined) return 1;

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1000) {
    throw invalid(`${name} must be a whole number.`);
  }

  return value;
};

const onlyFields = (value: Record<string, unknown>, allowed: string[], name: string) => {
  const unknownField = Object.keys(value).find(field => !allowed.includes(field));

  if (unknownField) throw invalid(`${name} cannot have the field "${unknownField}".`);
};

// Flat notes such as { side: "front" }.
const flatTexts = (value: unknown, name: string) => {
  if (value === undefined) return {};

  if (!isRecord(value) || Object.keys(value).length > MAX_METADATA_ENTRIES) {
    throw invalid(`${name} must be a short list of texts.`);
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      text(key, `${name} name`),
      text(entry, `${name}.${key}`),
    ]),
  );
};

/**
 * What an end user may add to their case: the list of documents they uploaded, and nothing a
 * reviewer or a check decides. Everything else is refused: a decision on a document, results of
 * checks, the entity, the workflow's own data. Each page must be a file of this case.
 *
 * A document is identified by its category and type, so sending the list again replaces the
 * earlier entry instead of adding a second one (see mergeSubmittedDocuments).
 */
export const toSubmittedDocuments = (context: unknown, caseFileIds: ReadonlySet<string>) => {
  if (!isRecord(context)) throw invalid('a context is required.');

  onlyFields(context, ['documents'], 'The context');

  const { documents } = context;

  if (!Array.isArray(documents) || !documents.length || documents.length > MAX_DOCUMENTS) {
    throw invalid(`between 1 and ${MAX_DOCUMENTS} documents are expected.`);
  }

  return {
    documents: documents.map((document: unknown) => {
      if (!isRecord(document)) throw invalid('a document must be an object.');

      onlyFields(document, DOCUMENT_FIELDS, 'A document');

      const category = kind(document.category, 'category');
      const type = kind(document.type, 'type');
      const { issuer, pages, properties } = document;

      if (issuer !== undefined && (!isRecord(issuer) || Object.keys(issuer).length > 1)) {
        throw invalid('issuer can only hold a country.');
      }

      // Properties are what a check reads from the document; the user does not supply them.
      if (properties !== undefined && (!isRecord(properties) || Object.keys(properties).length)) {
        throw invalid('properties must be empty.');
      }

      if (!Array.isArray(pages) || !pages.length || pages.length > MAX_PAGES) {
        throw invalid(`between 1 and ${MAX_PAGES} pages are expected.`);
      }

      return {
        id: `${category}/${type}`,
        category,
        type,
        issuer: {
          country: issuer?.country === undefined ? 'ZZ' : text(issuer.country, 'country'),
        },
        issuingVersion: wholeNumber(document.issuingVersion, 'issuingVersion'),
        version: wholeNumber(document.version, 'version'),
        properties: {},
        metadata: flatTexts(document.metadata, 'metadata'),
        pages: pages.map((page: unknown) => {
          if (!isRecord(page)) throw invalid('a page must be an object.');

          onlyFields(page, PAGE_FIELDS, 'A page');

          const ballerineFileId = text(page.ballerineFileId, 'ballerineFileId');

          if (!caseFileIds.has(ballerineFileId)) {
            throw invalid('a page refers to a file that was not uploaded for this case.');
          }

          return {
            ballerineFileId,
            metadata: flatTexts(page.metadata, 'page metadata'),
          };
        }),
      };
    }),
  };
};

export type SubmittedDocument = ReturnType<typeof toSubmittedDocuments>['documents'][number];

/** A reviewer approved or rejected the document. A request for a new photo is not final. */
export const hasFinalDecision = (document: unknown): document is Record<string, unknown> =>
  isRecord(document) &&
  isRecord(document.decision) &&
  ['approved', 'rejected'].includes(document.decision.status as string);

/** The files shown by the documents of a case that have a final decision. */
export const getDecidedFileIds = (caseDocuments: unknown) =>
  new Set(
    (Array.isArray(caseDocuments) ? caseDocuments : [])
      .filter(hasFinalDecision)
      .flatMap(document => (Array.isArray(document.pages) ? document.pages : []))
      .map((page: unknown) => (isRecord(page) ? page.ballerineFileId : undefined))
      .filter((fileId): fileId is string => typeof fileId === 'string'),
  );

const getPageFileIds = (document: unknown) =>
  isRecord(document) && Array.isArray(document.pages)
    ? document.pages.map((page: unknown) => (isRecord(page) ? page.ballerineFileId : undefined))
    : [];

const showsSameFiles = (first: unknown, second: unknown) =>
  JSON.stringify(getPageFileIds(first)) === JSON.stringify(getPageFileIds(second));

/**
 * The documents of a case after an end user sent theirs.
 *
 * A document the user sends again replaces the earlier entry as a whole, which also clears a
 * reviewer's request for a new photo and anything a check read from the old photos. Left to a
 * field-by-field merge, the new photos would sit under the old decision. For the same reason a
 * document that is already approved or rejected is refused, unless it is sent with the very
 * photos that were reviewed: then it stays as it is. Documents the user did not send, such as
 * ones the integrator supplied, stay as they are.
 */
export const mergeSubmittedDocuments = (caseDocuments: unknown, submitted: SubmittedDocument[]) => {
  const documents: unknown[] = Array.isArray(caseDocuments) ? [...caseDocuments] : [];

  for (const document of submitted) {
    const index = documents.findIndex(
      existing => isRecord(existing) && existing.id === document.id,
    );

    if (index === -1) {
      documents.push(document);
      continue;
    }

    if (!hasFinalDecision(documents[index])) {
      documents[index] = document;
      continue;
    }

    if (!showsSameFiles(documents[index], document)) {
      throw new ConflictException(
        `The document ${document.id} has been reviewed and can no longer be changed.`,
      );
    }
  }

  if (documents.length > MAX_CASE_DOCUMENTS) {
    throw invalid(`a case holds at most ${MAX_CASE_DOCUMENTS} documents.`);
  }

  return documents;
};
