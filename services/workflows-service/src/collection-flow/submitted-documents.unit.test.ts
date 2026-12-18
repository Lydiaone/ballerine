import { ConflictException } from '@nestjs/common';

import {
  assertDescribedDocuments,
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
      documents: [{ ...document(), id: 'passport~passport' }],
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
    ['a ":" in the category', { category: 'a:b', type: 'c' }],
    ['a "~" in the category', { category: 'a~b', type: 'c' }],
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

    expect(stored?.id).toBe('id_card~id_card@mj3k9x');
  });
});

describe('toSubmittedDocuments: texts a reviewer will see', () => {
  it.each([
    [
      'a script address as a side',
      { pages: [{ ...document().pages[0], metadata: { side: 'javascript:alert(1)' } }] },
    ],
    [
      'markup as a side',
      { pages: [{ ...document().pages[0], metadata: { side: '<b>front</b>' } }] },
    ],
    ['a web address as a note', { metadata: { source: 'https://evil.example' } }],
    ['a note with a strange name', { metadata: { 'a:b': 'x' } }],
    ['a country that is not a code', { issuer: { country: 'javascript:alert(1)' } }],
    ['a country in small letters', { issuer: { country: 'zz' } }],
  ])('refuses %s', (_, change) => {
    expect(submit({ documents: [{ ...document(), ...change }] })).toThrow(/Invalid documents/);
  });

  it('accepts plain notes and a country code', () => {
    const [stored] = toSubmittedDocuments(
      {
        documents: [
          { ...document(), metadata: { capture: 'auto, 2 tries' }, issuer: { country: 'TR' } },
        ],
      },
      FILES,
    ).documents;

    expect(stored?.metadata).toEqual({ capture: 'auto, 2 tries' });
    expect(stored?.issuer).toEqual({ country: 'TR' });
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

  it('keeps the request for a new photo while the document comes with the old one', () => {
    const sentBack = {
      ...submitted()[0],
      decision: { status: 'revision', revisionReason: 'blurry' },
    };

    expect(mergeSubmittedDocuments([sentBack], submitted())).toEqual([sentBack]);
  });

  it.each([
    [
      'in another order',
      [
        { ballerineFileId: 'file-selfie', metadata: { side: 'selfie' } },
        { ballerineFileId: 'file-front', metadata: { side: 'front' } },
      ],
    ],
    ['with a page left out', [{ ballerineFileId: 'file-selfie', metadata: { side: 'selfie' } }]],
    [
      'with only one of them replaced',
      [
        { ballerineFileId: 'file-new', metadata: { side: 'front' } },
        { ballerineFileId: 'file-selfie', metadata: { side: 'selfie' } },
      ],
    ],
  ])('keeps the request for a new photo while the old photos come %s', (_, pages) => {
    const sentBack = {
      ...submitted()[0],
      decision: { status: 'revision', revisionReason: 'blurry' },
    };
    const sentAgain = toSubmittedDocuments(
      { documents: [{ ...document(), pages }] },
      new Set([...FILES, 'file-new']),
    ).documents;

    expect(mergeSubmittedDocuments([sentBack], sentAgain)).toEqual([sentBack]);
  });

  it('refuses a file that is listed as a page twice', () => {
    const twice = toSubmittedDocuments(
      {
        documents: [
          {
            ...document(),
            pages: [
              { ballerineFileId: 'file-front', metadata: { side: 'front' } },
              { ballerineFileId: 'file-front', metadata: { side: 'selfie' } },
            ],
          },
        ],
      },
      FILES,
    ).documents;

    expect(() => mergeSubmittedDocuments([], twice)).toThrow(/one document only/);
  });

  it('refuses a file that is already a page of another document of the case', () => {
    const other = {
      id: 'id_card~id_card',
      pages: [{ ballerineFileId: 'file-selfie', metadata: { side: 'front' } }],
    };

    expect(() => mergeSubmittedDocuments([other], submitted())).toThrow(/one document only/);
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

describe('assertDescribedDocuments', () => {
  const described = ['passport', 'id_card'].map(kind => ({
    category: kind,
    type: kind,
    issuer: { country: 'ZZ' },
    issuingVersion: 1,
    version: 1,
  }));
  const sent = (overrides: Record<string, unknown> = {}) =>
    toSubmittedDocuments({ documents: [{ ...document(), ...overrides }] }, FILES).documents;

  it('takes a document the workflow describes', () => {
    expect(() => assertDescribedDocuments(sent(), described)).not.toThrow();
    expect(() =>
      assertDescribedDocuments(sent({ category: 'id_card', type: 'id_card' }), described),
    ).not.toThrow();
  });

  it.each([
    ['another country', { issuer: { country: 'US' } }],
    ['a category of its own', { category: 'idcard' }],
    ['a type of its own', { type: 'passport_2' }],
    ['a category and type that are each known but do not go together', { type: 'id_card' }],
    ['another version', { version: 2 }],
    ['another issuing version', { issuingVersion: 3 }],
  ])('refuses a document under %s', (_, overrides) => {
    expect(() => assertDescribedDocuments(sent(overrides), described)).toThrow(
      /takes no document of the kind/,
    );
  });

  it('refuses every document when the workflow describes none', () => {
    expect(() => assertDescribedDocuments(sent(), undefined)).toThrow(/takes no document/);
    expect(() => assertDescribedDocuments(sent(), [])).toThrow(/takes no document/);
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
