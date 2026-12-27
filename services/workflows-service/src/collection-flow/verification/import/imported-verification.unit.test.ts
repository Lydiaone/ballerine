import {
  describeImport,
  getImportedFrom,
  ImportError,
  toImportedDocument,
  toImportedFrom,
  toImportedVerification,
} from './imported-verification';

// The start of each kind of file is all its type is worked out from.
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypmp42'),
  Buffer.alloc(64, 0),
]);
const HTML = Buffer.from('<!doctype html><script>alert(1)</script>');

const base64 = (content: Buffer) => content.toString('base64');

const record = (changes: Record<string, unknown> = {}) => ({
  formatVersion: 1,
  provider: 'shufti',
  reference: 'ref_abc_123',
  userId: 'user-1',
  decision: 'approved',
  decidedAt: '2026-07-14T09:30:00Z',
  documentKind: 'id_card',
  properties: {
    firstName: 'ANNA MARIA',
    lastName: 'ERIKSSON',
    dateOfBirth: '1974-08-12',
  },
  photos: { front: base64(JPEG), back: base64(PNG), selfie: base64(JPEG) },
  attachments: [
    { name: 'verification_report.pdf', content: base64(PDF) },
    { name: 'verification_video.mp4', content: base64(MP4) },
    {
      name: 'status.json',
      content: base64(Buffer.from('{"event":"verification.accepted"}')),
    },
  ],
  ...changes,
});

const parse = (changes: Record<string, unknown> = {}) =>
  toImportedVerification(JSON.stringify(record(changes)));

const refused = async (changes: Record<string, unknown>) => {
  const error = await parse(changes).catch(caught => caught);

  expect(error).toBeInstanceOf(ImportError);

  return (error as ImportError).message;
};

describe('toImportedVerification', () => {
  it("takes a decided verification with its photos and the provider's records", async () => {
    const imported = await parse();

    expect(imported).toMatchObject({
      provider: 'shufti',
      reference: 'ref_abc_123',
      userId: 'user-1',
      decision: 'approved',
      rejectionReason: null,
      documentKind: 'id_card',
      properties: {
        firstName: 'ANNA MARIA',
        lastName: 'ERIKSSON',
        dateOfBirth: '1974-08-12',
      },
    });
    expect(imported.decidedAt.toISOString()).toBe('2026-07-14T09:30:00.000Z');
    // Each file's type is what its content says.
    expect(
      imported.photos.map(({ side, mimeType, extension }) => [side, mimeType, extension]),
    ).toEqual([
      ['front', 'image/jpeg', 'jpg'],
      ['back', 'image/png', 'png'],
      ['selfie', 'image/jpeg', 'jpg'],
    ]);
    expect(imported.attachments.map(({ name, mimeType }) => [name, mimeType])).toEqual([
      ['verification_report.pdf', 'application/pdf'],
      ['verification_video.mp4', 'video/mp4'],
      ['status.json', 'application/json'],
    ]);
    expect(imported.photos[0]?.content.equals(JPEG)).toBe(true);
  });

  it("takes a rejected one with the provider's reason, as one short line", async () => {
    const imported = await parse({
      decision: 'rejected',
      rejectionReason: ' Entire document\nis not visible ',
    });

    expect(imported.rejectionReason).toBe('Entire document is not visible');
    expect(await refused({ decision: 'rejected' })).toMatch(/rejectionReason/);
  });

  it('takes a reason with a colon in it, which is no address', async () => {
    const reason = 'Matched as a Politically Exposed Person (PEP): holds a public position.';

    expect((await parse({ decision: 'rejected', rejectionReason: reason })).rejectionReason).toBe(
      reason,
    );
  });

  it('takes a moment given with another time zone', async () => {
    const imported = await parse({ decidedAt: '2026-07-14T12:30:00+03:00' });

    expect(imported.decidedAt.toISOString()).toBe('2026-07-14T09:30:00.000Z');
  });

  it('keeps no reason on an approved one', async () => {
    expect((await parse({ rejectionReason: 'left over' })).rejectionReason).toBeNull();
  });

  it('takes a document photo alone, and a selfie alone', async () => {
    expect((await parse({ photos: { front: base64(JPEG) } })).photos).toHaveLength(1);
    expect((await parse({ photos: { selfie: base64(JPEG) } })).photos[0]?.side).toBe('selfie');
  });

  it.each([
    ['a line that is not JSON', undefined, /not JSON/],
    ['another format', { formatVersion: 2 }, /formatVersion/],
    ['a provider that is not a plain name', { provider: 'Shufti Pro' }, /provider/],
    ['a reference with a space', { reference: 'ref 1' }, /reference/],
    ['a reference with a comma', { reference: 'ref,1' }, /reference/],
    ['a reference a spreadsheet would compute', { reference: '=1+1' }, /reference/],
    ['a user id with a colon', { userId: 'https:example.com' }, /userId/],
    ['no decision', { decision: 'pending' }, /decision/],
    ['a kind of document the workflow does not have', { documentKind: 'visa' }, /documentKind/],
    ['a date in the future', { decidedAt: '2999-01-01T00:00:00Z' }, /decidedAt/],
    ['a date that is none', { decidedAt: 'last week' }, /decidedAt/],
    ['a date without a time zone', { decidedAt: '2026-07-14T09:30:00' }, /decidedAt/],
    ['a date in another notation', { decidedAt: '07/08/2026' }, /decidedAt/],
    ['a day that does not exist', { decidedAt: '2026-02-31T09:30:00Z' }, /decidedAt/],
    [
      'a reason that is an address',
      { decision: 'rejected', rejectionReason: 'javascript:alert(1)' },
      /rejectionReason/,
    ],
    [
      'a reason that is a link',
      { decision: 'rejected', rejectionReason: 'https://example.com/x' },
      /rejectionReason/,
    ],
    [
      'a reason with markup',
      { decision: 'rejected', rejectionReason: 'see <b>this</b>' },
      /rejectionReason/,
    ],
    ['an email that is none', { email: 'not an address' }, /email/],
    ['a face result that is not yes or no', { faceMatched: 1 }, /faceMatched/],
    ['no photo', { photos: {} }, /without a photo/],
    [
      'a photo under another name',
      { photos: { front: base64(JPEG), left: base64(JPEG) } },
      /photos/,
    ],
    ['a photo that is not base64', { photos: { front: 'not base64!' } }, /photos.front/],
    ['a page of markup as a photo', { photos: { front: base64(HTML) } }, /photos.front/],
    ['a PDF as a photo', { photos: { front: base64(PDF) } }, /photos.front/],
    [
      'a page of markup as a record',
      { attachments: [{ name: 'a.pdf', content: base64(HTML) }] },
      /attachments\[0\]/,
    ],
    [
      'a record whose name is a path',
      { attachments: [{ name: '../a.pdf', content: base64(PDF) }] },
      /name/,
    ],
    [
      'broken JSON as a record',
      { attachments: [{ name: 'a.json', content: base64(Buffer.from('{')) }] },
      /JSON/,
    ],
    [
      'a property the documents do not have',
      { properties: { isFaceMatching: true } },
      /unknown field/,
    ],
    [
      'a name that is an address',
      { properties: { firstName: 'javascript:alert(1)' } },
      /properties.firstName/,
    ],
    [
      'a day that does not exist',
      { properties: { dateOfBirth: '1990-02-31' } },
      /properties.dateOfBirth/,
    ],
  ])('refuses %s', async (_name, changes, message) => {
    const error = await (changes
      ? parse(changes)
      : toImportedVerification('{"formatVersion": 1')
    ).catch(caught => caught);

    expect(error).toBeInstanceOf(ImportError);
    expect((error as ImportError).message).toMatch(message);
  });

  it('never repeats a value in what it says is wrong', async () => {
    const message = await refused({
      properties: { firstName: 'SECRET<NAME>' },
    });

    expect(message).not.toContain('SECRET');
  });
});

describe('toImportedDocument', () => {
  const importedAt = new Date('2026-12-27T12:00:00Z');

  it("is the case's document, with the provider's decision and nothing of the checks", async () => {
    const imported = await parse({ faceMatched: true });
    const document = toImportedDocument(
      imported,
      { front: 'file-front', back: 'file-back', selfie: 'file-selfie' },
      importedAt,
    );

    expect(document).toEqual({
      id: 'id_card~id_card',
      category: 'id_card',
      type: 'id_card',
      issuer: { country: 'ZZ' },
      issuingVersion: 1,
      version: 1,
      properties: {
        firstName: 'ANNA MARIA',
        lastName: 'ERIKSSON',
        dateOfBirth: '1974-08-12',
        isFaceMatching: true,
        automaticChecks:
          'Not checked by this service. Approved by shufti on 2026-07-14 and imported on 2026-12-27',
      },
      metadata: {},
      pages: [
        { ballerineFileId: 'file-front', metadata: { side: 'front' } },
        { ballerineFileId: 'file-back', metadata: { side: 'back' } },
        { ballerineFileId: 'file-selfie', metadata: { side: 'selfie' } },
      ],
      decision: { status: 'approved' },
    });
  });

  it('carries the reason of a rejection, and only the photos there are', async () => {
    const imported = await parse({
      decision: 'rejected',
      rejectionReason: 'Entire document is not visible',
      photos: { front: base64(JPEG) },
    });
    const document = toImportedDocument(imported, { front: 'file-front' }, importedAt);

    expect(document.decision).toEqual({
      status: 'rejected',
      rejectionReason: 'Entire document is not visible',
    });
    expect(document.pages).toEqual([
      { ballerineFileId: 'file-front', metadata: { side: 'front' } },
    ]);
    expect(document.properties).not.toHaveProperty('isFaceMatching');
    expect(describeImport(imported, importedAt)).toMatch(
      /^Not checked by this service. Rejected by/,
    );
  });
});

describe('getImportedFrom', () => {
  it('reads back what an import wrote', async () => {
    const imported = await parse();
    const importedFrom = toImportedFrom(imported, new Date('2026-12-27T12:00:00Z'));

    expect(getImportedFrom({ metadata: { importedFrom } })).toEqual({
      provider: 'shufti',
      reference: 'ref_abc_123',
      decision: 'approved',
      reason: null,
      decidedAt: '2026-07-14T09:30:00.000Z',
      importedAt: '2026-12-27T12:00:00.000Z',
    });
  });

  it('has the reason of a rejection, which a case with a selfie alone shows nowhere else', async () => {
    const imported = await parse({
      decision: 'rejected',
      rejectionReason: 'End user did not submit complete verification proofs or data.',
      photos: { selfie: base64(JPEG) },
    });
    const importedFrom = toImportedFrom(imported, new Date('2026-12-27T12:00:00Z'));

    expect(getImportedFrom({ metadata: { importedFrom } })).toMatchObject({
      decision: 'rejected',
      reason: 'End user did not submit complete verification proofs or data.',
    });
  });

  it.each([undefined, null, {}, { metadata: {} }, { metadata: { importedFrom: [] } }])(
    'is null for a case that holds %p',
    context => {
      expect(getImportedFrom(context)).toBeNull();
    },
  );
});
