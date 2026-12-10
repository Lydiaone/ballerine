import { ConflictException } from '@nestjs/common';

import {
  getDecidedFileIds,
  mergeSubmittedDocuments,
  toSubmittedDocuments,
} from './submitted-documents';

const FILES = new Set(['file-front', 'file-selfie']);

// What the verification page sends.
const document = () => ({
  metadata: {},
  type: 'passport',
  category: 'passport',
  properties: {},
  issuingVersion: 1,
  version: 1,
  issuer: { country: 'ZZ' },
  pages: [
    { ballerineFileId: 'file-front', metadata: { side: 'front' } },
    { ballerineFileId: 'file-selfie', metadata: { side: 'selfie' } },
  ],
});

const submit = (context: unknown) => () => toSubmittedDocuments(context, FILES);

describe('toSubmittedDocuments', () => {
  it('accepts the documents the verification page sends', () => {
    expect(toSubmittedDocuments({ documents: [document()] }, FILES)).toEqual({
      documents: [{ ...document(), id: 'passport/passport' }],
    });
  });

  it('gives a document the same id every time, so sending it again adds no second entry', () => {
    const [first] = toSubmittedDocuments({ documents: [document()] }, FILES).documents;
    const [again] = toSubmittedDocuments(
      { documents: [{ ...document(), id: 'something-else' }] },
      FILES,
    ).documents;

    expect(again?.id).toBe(first?.id);
  });

  it.each([
    [
      'a decision on a document',
      { documents: [{ ...document(), decision: { status: 'approved' } }] },
    ],
    ['results of checks', { documents: [document()], pluginsOutput: { kyc: { result: 'clear' } } }],
    [
      'the entity',
      {
        documents: [document()],
        entity: { ballerineEntityId: 'someone-else' },
      },
    ],
    ['workflow data', { documents: [document()], metadata: { token: 'x' } }],
    ['the collection flow state', { collectionFlow: { state: { status: 'completed' } } }],
    [
      'data read from the document',
      { documents: [{ ...document(), properties: { firstName: 'Jane' } }] },
    ],
    [
      'a decision hidden in a page',
      {
        documents: [
          {
            ...document(),
            pages: [
              {
                ballerineFileId: 'file-front',
                metadata: {},
                decision: 'approved',
              },
            ],
          },
        ],
      },
    ],
    [
      'nested data in metadata',
      {
        documents: [{ ...document(), metadata: { decision: { status: 'approved' } } }],
      },
    ],
  ])('refuses %s', (_name, context) => {
    expect(submit(context)).toThrow(/Invalid documents/);
  });

  it('refuses a page that is not a file of this case', () => {
    const context = {
      documents: [
        {
          ...document(),
          pages: [{ ballerineFileId: 'file-of-another-case', metadata: {} }],
        },
      ],
    };

    expect(submit(context)).toThrow(/not uploaded for this case/);
  });

  it.each([
    ['no context', undefined],
    ['no documents', { documents: [] }],
    ['a document without pages', { documents: [{ ...document(), pages: [] }] }],
    ['a document without a type', { documents: [{ ...document(), type: undefined }] }],
    ['too many documents', { documents: Array.from({ length: 11 }, document) }],
  ])('refuses %s', (_name, context) => {
    expect(submit(context)).toThrow(/Invalid documents/);
  });
});

describe('toSubmittedDocuments: one spelling per kind of document', () => {
  it.each([
    ['a "/" in the category', { category: 'a/b', type: 'c' }],
    ['a "/" in the type', { category: 'a', type: 'b/c' }],
    ['capitals', { category: 'Passport', type: 'passport' }],
    ['spaces', { category: 'passport', type: 'passport ' }],
    ['an empty name', { category: '', type: 'passport' }],
  ])('refuses %s', (_name, kind) => {
    expect(submit({ documents: [{ ...document(), ...kind }] })).toThrow(/lower-case name/);
  });

  it('accepts the suffix the verification page may add to a type', () => {
    const [stored] = toSubmittedDocuments(
      { documents: [{ ...document(), category: 'id_card', type: 'id_card@mj3k9x' }] },
      FILES,
    ).documents;

    expect(stored?.id).toBe('id_card/id_card@mj3k9x');
  });
});

describe('mergeSubmittedDocuments', () => {
  const submitted = () => toSubmittedDocuments({ documents: [document()] }, FILES).documents;
  // The entry of an earlier submission, with other photos.
  const earlier = (decision?: Record<string, unknown>) => ({
    ...submitted()[0],
    pages: [{ ballerineFileId: 'file-old', metadata: { side: 'front' } }],
    properties: { firstName: 'Read from the old photo' },
    ...(decision && { decision }),
  });

  it('adds a document the case does not hold yet', () => {
    const fromIntegrator = { id: 'a-uuid', category: 'passport', type: 'passport' };

    expect(mergeSubmittedDocuments([fromIntegrator], submitted())).toEqual([
      fromIntegrator,
      ...submitted(),
    ]);
    expect(mergeSubmittedDocuments(undefined, submitted())).toEqual(submitted());
  });

  it('replaces the earlier entry as a whole: no old photo, reading or decision is left', () => {
    expect(mergeSubmittedDocuments([earlier()], submitted())).toEqual(submitted());
  });

  it("clears a reviewer's request for a new photo once the document is sent again", () => {
    const [merged] = mergeSubmittedDocuments(
      [earlier({ status: 'revision', revisionReason: 'blurry' })],
      submitted(),
    );

    expect(merged).toEqual(submitted()[0]);
    expect(merged).not.toHaveProperty('decision');
  });

  it.each(['approved', 'rejected'])(
    'refuses to put new photos under a document that is already %s',
    status => {
      expect(() => mergeSubmittedDocuments([earlier({ status })], submitted())).toThrow(
        ConflictException,
      );
    },
  );

  it.each(['approved', 'rejected'])(
    'leaves a document that is %s as it is when it is sent again with the reviewed photos',
    status => {
      const reviewed = {
        ...submitted()[0],
        properties: { firstName: 'Jane' },
        decision: { status },
      };

      expect(mergeSubmittedDocuments([reviewed], submitted())).toEqual([reviewed]);
    },
  );

  it('leaves documents without an id alone instead of merging by position', () => {
    const legacy = { category: 'id_card', type: 'id_card', decision: { status: 'approved' } };

    expect(mergeSubmittedDocuments([legacy], submitted())).toEqual([legacy, ...submitted()]);
  });

  it('refuses more documents than a case holds', () => {
    const many = Array.from({ length: 20 }, (_, index) => ({ id: `other/${index}` }));

    expect(() => mergeSubmittedDocuments(many, submitted())).toThrow(/at most 20 documents/);
  });
});

describe('getDecidedFileIds', () => {
  it('lists the files of approved and rejected documents only', () => {
    const page = (ballerineFileId: string) => ({ ballerineFileId });

    expect([
      ...getDecidedFileIds([
        { decision: { status: 'approved' }, pages: [page('a'), page('b')] },
        { decision: { status: 'rejected' }, pages: [page('c')] },
        { decision: { status: 'revision' }, pages: [page('d')] },
        { pages: [page('e')] },
        'not a document',
      ]),
    ]).toEqual(['a', 'b', 'c']);
    expect(getDecidedFileIds(undefined).size).toBe(0);
  });
});
