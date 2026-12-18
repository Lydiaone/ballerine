import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

import { toReviewerDocumentEdit } from './reviewer-document-edit';

const propertiesSchema = {
  properties: {
    firstName: { type: 'string' },
    lastName: { type: 'string' },
    isFaceMatching: { type: 'boolean', isEditable: false },
    automaticChecks: { type: 'string', isEditable: false },
  },
};

const stored = () => ({
  id: 'passport~passport',
  category: 'passport',
  type: 'passport',
  issuer: { country: 'ZZ' },
  issuingVersion: 1,
  version: 1,
  properties: { firstName: 'ANNA MARLA', isFaceMatching: false },
  pages: [{ ballerineFileId: 'file-1' }],
});

const edit = (sent: unknown, overrides: Record<string, unknown> = {}) =>
  toReviewerDocumentEdit({
    state: 'manual_review',
    stored: stored(),
    sent,
    propertiesSchema,
    ...overrides,
  });

describe('toReviewerDocumentEdit', () => {
  it('keeps the corrections to what was read', () => {
    expect(edit({ properties: { firstName: 'ANNA MARIA', lastName: 'ERIKSSON' } })).toEqual({
      category: 'passport',
      type: 'passport',
      issuer: { country: 'ZZ' },
      issuingVersion: 1,
      version: 1,
      properties: { firstName: 'ANNA MARIA', lastName: 'ERIKSSON' },
    });
  });

  it('drops a decision, other photos and what the checks found', () => {
    const result = edit({
      id: 'id_card~id_card',
      type: 'id_card',
      decision: { status: 'approved' },
      pages: [{ ballerineFileId: 'file-2' }],
      properties: {
        firstName: 'ANNA MARIA',
        isFaceMatching: true,
        automaticChecks: 'Nothing found',
        somethingElse: 'x',
      },
    });

    expect(result).toEqual({
      category: 'passport',
      type: 'passport',
      issuer: { country: 'ZZ' },
      issuingVersion: 1,
      version: 1,
      properties: { firstName: 'ANNA MARIA' },
    });
  });

  it.each(['awaiting_capture', 'automatic_checks', 'revision', 'approved', 'rejected', null])(
    'refuses an edit while the case is in %s',
    state => {
      expect(() => edit({ properties: {} }, { state })).toThrow(ConflictException);
    },
  );

  it.each(['approved', 'rejected'])('refuses an edit of a document that is %s', status => {
    expect(() =>
      edit({ properties: {} }, { stored: { ...stored(), decision: { status } } }),
    ).toThrow(ConflictException);
  });

  it('does not know a document the case does not hold', () => {
    expect(() => edit({ properties: {} }, { stored: undefined })).toThrow(NotFoundException);
  });

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'https://evil.example',
    'data:text/html,x',
    // Browsers drop tabs, line breaks and leading control characters from an address.
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\u0001javascript:alert(1)',
    'ANNA\u0000',
    '12:30',
    'x'.repeat(129),
    { nested: true },
    42,
  ])('refuses %p as a field', value => {
    expect(() => edit({ properties: { firstName: value } })).toThrow(BadRequestException);
  });

  it('takes an edit without fields as one that changes nothing', () => {
    expect(edit({}).properties).toEqual({});
    expect(edit(undefined).properties).toEqual({});
  });
});
