import { CommonWorkflowStates } from '@ballerine/common';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { hasFinalDecision } from '../submitted-documents';

const MAX_TEXT_LENGTH = 128;
// A colon makes a text an address ("https:", "javascript:"), which the back office shows as a
// link; browsers drop tabs, line breaks and other control characters when they read one, so
// "java<tab>script:" is one too. A field of an identity document holds neither.
// eslint-disable-next-line no-control-regex
const ADDRESS_PATTERN = /[:\u0000-\u001f\u007f]/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The fields of a document that its schema lets a reviewer correct. */
const getEditableFields = (propertiesSchema: unknown) => {
  const properties = isRecord(propertiesSchema) ? propertiesSchema.properties : undefined;

  return Object.entries(isRecord(properties) ? properties : {})
    .filter(([, field]) => !isRecord(field) || field.isEditable !== false)
    .map(([name]) => name);
};

/**
 * What a reviewer's edit of a verification's document comes down to: corrections to what was
 * read, on a document of a case in review that is not decided yet.
 *
 * The back office's route for this merges whatever it is sent into the document. Taken as it
 * is, it would also set a decision, swap the photos, or rewrite what the automatic checks
 * found, in any state of the case. Everything but the editable fields is dropped here.
 */
export const toReviewerDocumentEdit = ({
  state,
  stored,
  sent,
  propertiesSchema,
}: {
  state: string | null;
  stored: unknown;
  sent: unknown;
  propertiesSchema: unknown;
}) => {
  if (state !== CommonWorkflowStates.MANUAL_REVIEW) {
    throw new ConflictException('This verification is not waiting for a review.');
  }

  if (!isRecord(stored)) throw new NotFoundException('Document not found');

  // (Asked of the unnarrowed value: the check is a type guard and would narrow `stored` away.)
  if (hasFinalDecision(stored as unknown)) {
    throw new ConflictException('This document has been decided and can no longer be changed.');
  }

  const sentProperties = isRecord(sent) && isRecord(sent.properties) ? sent.properties : {};
  const properties = Object.fromEntries(
    getEditableFields(propertiesSchema)
      .filter(name => sentProperties[name] !== undefined && sentProperties[name] !== null)
      .map(name => {
        const value = sentProperties[name];

        if (typeof value === 'boolean') return [name, value];

        if (
          typeof value !== 'string' ||
          value.length > MAX_TEXT_LENGTH ||
          ADDRESS_PATTERN.test(value)
        ) {
          throw new BadRequestException(`${name} must be a short plain text.`);
        }

        return [name, value];
      }),
  );

  // The fields that identify the document's kind come from the stored document, so the edit
  // stays an edit of this document and its schema is found.
  return {
    category: stored.category,
    type: stored.type,
    issuer: stored.issuer,
    issuingVersion: stored.issuingVersion,
    version: stored.version,
    properties,
  };
};
