import {
  CheckFlag,
  describeFlags,
  getPhotosToCheck,
  isSamePhotos,
  readIdentity,
  toDocumentCheck,
  toDocumentProperties,
  toFaceSummary,
  toReadingSummary,
} from './check-results';
import type { IDocumentReading, IFaceMatch } from './verification-service.client';

const reading = (overrides: Partial<IDocumentReading> = {}): IDocumentReading => ({
  identity: {
    source: 'mrz',
    surname: 'ERIKSSON',
    givenNames: 'ANNA MARIA',
    birthDate: '1974-08-12',
    sex: 'F',
    documentNumber: 'L898902C3',
    expiryDate: '2032-04-15',
    issuingCountry: 'UTO',
    nationality: 'UTO',
  },
  checks: [
    { name: 'mrz-check-digits', result: 'pass', detail: null },
    { name: 'not-expired', result: 'pass', detail: null },
    { name: 'name-printed-on-document', result: 'pass', detail: null },
    { name: 'portrait-found', result: 'pass', detail: null },
  ],
  mrz: { found: true, valid: true, problem: null },
  portrait: { faces: 1 },
  ...overrides,
});

const face = (overrides: Partial<IFaceMatch> = {}): IFaceMatch => ({
  decision: 'match',
  similarity: 0.71,
  issues: [],
  thresholds: { match: 0.5, review: 0.3, calibrated: true },
  model: 'auraface-v1',
  ...overrides,
});

const page = (side: string, fileId = `file-${side}`) => ({
  ballerineFileId: fileId,
  metadata: { side },
});

const photos = { front: 'file-front', selfie: 'file-selfie' };

const check = ({
  read,
  compared,
  flags,
}: {
  read?: IDocumentReading;
  compared?: IFaceMatch;
  flags?: Array<typeof CheckFlag.CHECKS_NOT_RUN>;
} = {}) =>
  toDocumentCheck({
    photos,
    reading: read && toReadingSummary(read),
    face: compared && toFaceSummary(compared),
    flags,
  });

describe('toDocumentCheck', () => {
  it('has no flags when every check passed', () => {
    expect(check({ read: reading(), compared: face() }).flags).toEqual([]);
  });

  it('keeps the outcome of the checks and the files, without what was read from the photo', () => {
    const result = check({ read: reading(), compared: face() });

    expect(result.photos).toEqual(photos);
    expect(result.reading).toEqual({
      source: 'mrz',
      mrzFound: true,
      mrzValid: true,
      checks: [
        { name: 'mrz-check-digits', result: 'pass' },
        { name: 'not-expired', result: 'pass' },
        { name: 'name-printed-on-document', result: 'pass' },
        { name: 'portrait-found', result: 'pass' },
      ],
      leftOut: [],
    });
    expect(result.face).toEqual({
      decision: 'match',
      similarity: 0.71,
      issues: [],
      calibrated: true,
      model: 'auraface-v1',
    });
    expect(JSON.stringify(result)).not.toContain('ERIKSSON');
  });

  it.each([
    ['mrz-check-digits', CheckFlag.MRZ_CHECK_DIGITS_FAILED],
    ['not-expired', CheckFlag.EXPIRED],
    ['sides-belong-together', CheckFlag.SIDES_DIFFER],
    ['name-printed-on-document', CheckFlag.NAME_NOT_PRINTED],
    ['portrait-found', CheckFlag.NO_PORTRAIT],
  ])('flags a failed %s check', (name, flag) => {
    const failed = reading({ checks: [{ name, result: 'fail', detail: null }] });

    expect(check({ read: failed }).flags).toEqual([flag]);
  });

  it('does not flag a check that could not be made', () => {
    const unknown = reading({
      checks: [{ name: 'name-printed-on-document', result: 'unknown', detail: null }],
    });

    expect(check({ read: unknown }).flags).toEqual([]);
  });

  it('flags a document without a machine-readable zone or barcode', () => {
    const unreadable = reading({ identity: { source: null }, checks: [] });

    expect(check({ read: unreadable }).flags).toEqual([CheckFlag.NOT_MACHINE_READABLE]);
  });

  it('flags data that comes from a barcode alone, which anyone can print', () => {
    const barcode = reading({ identity: { ...reading().identity, source: 'barcode' } });

    expect(check({ read: barcode }).flags).toEqual([CheckFlag.IDENTITY_FROM_BARCODE]);
  });

  it('flags a reading with a value that was left out', () => {
    const forged = reading({
      identity: { ...reading().identity, surname: 'javascript:alert(1)' },
    });
    const result = check({ read: forged });

    expect(result.flags).toEqual([CheckFlag.VALUE_LEFT_OUT]);
    expect(result.reading?.leftOut).toEqual(['lastName']);
    expect(JSON.stringify(result)).not.toContain('javascript');
  });

  it.each([
    ['no-match', CheckFlag.FACE_NO_MATCH],
    ['review', CheckFlag.FACE_UNCERTAIN],
    ['unusable', CheckFlag.FACE_NOT_COMPARABLE],
  ] as const)('flags a face comparison that ends in %s', (decision, flag) => {
    expect(check({ compared: face({ decision }) }).flags).toEqual([flag]);
  });

  it('flags a match made with thresholds that were never measured', () => {
    const uncalibrated = face({ thresholds: { match: 0.5, review: 0.3, calibrated: false } });

    expect(check({ compared: uncalibrated }).flags).toEqual([
      CheckFlag.FACE_THRESHOLDS_NOT_CALIBRATED,
    ]);
  });

  it('says nothing about thresholds when no comparison took place', () => {
    const unusable = face({
      decision: 'unusable',
      thresholds: { match: 0.5, review: 0.3, calibrated: false },
    });

    expect(check({ compared: unusable }).flags).toEqual([CheckFlag.FACE_NOT_COMPARABLE]);
  });

  it('keeps a flag raised before the checks, once', () => {
    expect(check({ flags: [CheckFlag.CHECKS_NOT_RUN, CheckFlag.CHECKS_NOT_RUN] })).toEqual({
      flags: [CheckFlag.CHECKS_NOT_RUN],
      photos,
    });
  });

  it('keeps why a photo was refused', () => {
    expect(
      toDocumentCheck({
        photos,
        flags: [CheckFlag.PHOTO_NOT_USABLE],
        problem: 'image: not an image',
      }).problem,
    ).toBe('image: not an image');
  });
});

describe('describeFlags', () => {
  it('reads as one line for the reviewer', () => {
    expect(describeFlags([CheckFlag.EXPIRED, CheckFlag.FACE_NO_MATCH])).toBe(
      'The document has expired; The selfie does not match the portrait',
    );
  });

  it('says so when nothing was found', () => {
    expect(describeFlags([])).toBe('Nothing found');
  });

  it('has a text for every flag', () => {
    Object.values(CheckFlag).forEach(flag => {
      expect(describeFlags([flag])).toMatch(/^[A-Z]/);
    });
  });
});

describe('readIdentity', () => {
  it('names what was read the way the back office does', () => {
    expect(readIdentity(reading())).toEqual({
      values: {
        firstName: 'ANNA MARIA',
        lastName: 'ERIKSSON',
        documentNumber: 'L898902C3',
        dateOfBirth: '1974-08-12',
        expirationDate: '2032-04-15',
        nationality: 'UTO',
        issuingCountry: 'UTO',
        sex: 'F',
      },
      leftOut: [],
    });
  });

  it('leaves out what could not be read, without calling it implausible', () => {
    const partial = reading({
      identity: { source: 'mrz', surname: 'ERIKSSON', givenNames: null, birthDate: null },
    });

    expect(readIdentity(partial)).toEqual({ values: { lastName: 'ERIKSSON' }, leftOut: [] });
  });

  it('takes nothing from a document that is not machine readable', () => {
    expect(readIdentity(reading({ identity: { source: null, surname: 'X' } }))).toEqual({
      values: {},
      leftOut: [],
    });
  });

  it.each([
    ['a script address as a name', { surname: 'javascript:alert(1)' }, 'lastName'],
    ['a web address as a name', { givenNames: 'https://evil.example/x' }, 'firstName'],
    ['markup as a name', { surname: '<img src=x onerror=alert(1)>' }, 'lastName'],
    ['a very long name', { surname: 'A'.repeat(65) }, 'lastName'],
    ['text as a document number', { documentNumber: 'data:text/html,<script>' }, 'documentNumber'],
    ['a date in another form', { birthDate: '12.08.1974' }, 'dateOfBirth'],
    ['a day that does not exist', { expiryDate: '2030-02-31' }, 'expirationDate'],
    ['a month that does not exist', { birthDate: '1974-13-01' }, 'dateOfBirth'],
    ['a date of zeros', { birthDate: '0000-00-00' }, 'dateOfBirth'],
    ['a long text as a country', { issuingCountry: 'javascript:1' }, 'issuingCountry'],
    ['a number as a name', { surname: 42 as never }, 'lastName'],
  ])('leaves out %s', (_, identity, field) => {
    const { values, leftOut } = readIdentity(
      reading({ identity: { ...reading().identity, ...identity } }),
    );

    expect(leftOut).toEqual([field]);
    expect(values).not.toHaveProperty(field);
  });

  it.each(["O'CONNOR", 'MÜLLER-LÜDENSCHEIDT', 'NGUYỄN', 'DE LA CRUZ', 'ST. JOHN'])(
    'keeps the name %s',
    surname => {
      expect(
        readIdentity(reading({ identity: { ...reading().identity, surname } })).values.lastName,
      ).toBe(surname);
    },
  );
});

describe('toDocumentProperties', () => {
  it('fills the fields a reviewer sees from what was read and compared', () => {
    expect(
      toDocumentProperties(readIdentity(reading()).values, toFaceSummary(face())),
    ).toMatchObject({ firstName: 'ANNA MARIA', lastName: 'ERIKSSON', isFaceMatching: true });
  });

  it('says the face does not match on a clear mismatch', () => {
    expect(toDocumentProperties(undefined, toFaceSummary(face({ decision: 'no-match' })))).toEqual({
      isFaceMatching: false,
    });
  });

  it.each(['review', 'unusable'] as const)(
    'says neither match nor mismatch when the comparison ends in %s',
    decision => {
      expect(toDocumentProperties(undefined, toFaceSummary(face({ decision })))).toEqual({});
    },
  );

  it('is empty without a reading and a comparison', () => {
    expect(toDocumentProperties()).toEqual({});
  });
});

describe('getPhotosToCheck', () => {
  it('finds the sides of a card and the selfie sent along with it', () => {
    expect(
      getPhotosToCheck([
        { id: 'id_card~id_card', pages: [page('front'), page('back'), page('selfie')] },
      ]),
    ).toEqual({
      selfie: 'file-selfie',
      documents: [
        { documentId: 'id_card~id_card', scope: 'all', front: 'file-front', back: 'file-back' },
      ],
    });
  });

  it('finds a selfie that is a document of its own', () => {
    expect(
      getPhotosToCheck([
        { id: 'passport~passport', pages: [page('front')] },
        { id: 'selfie~selfie', pages: [page('selfie')] },
      ]),
    ).toEqual({
      selfie: 'file-selfie',
      documents: [
        { documentId: 'passport~passport', scope: 'all', front: 'file-front', back: undefined },
      ],
    });
  });

  it('checks again a document that was sent back for a new photo', () => {
    const { documents } = getPhotosToCheck([
      { id: 'id_card~id_card', decision: { status: 'revision' }, pages: [page('front')] },
    ]);

    expect(documents).toEqual([expect.objectContaining({ scope: 'all' })]);
  });

  describe('a document a reviewer has decided on', () => {
    const decided = (status: string) => [
      {
        id: 'passport~passport',
        decision: { status },
        pages: [page('front', 'file-passport')],
      },
      { id: 'selfie~selfie', pages: [page('selfie', 'file-selfie-2')] },
    ];
    const earlier = (selfie: string) => ({
      documents: [
        {
          documentId: 'passport~passport',
          photos: { front: 'file-passport', selfie },
          reading: { source: 'mrz', mrzFound: true, mrzValid: true, checks: [], leftOut: [] },
        },
      ],
    });

    it.each(['approved', 'rejected'])(
      'is left alone when it is %s and was compared with this selfie',
      status => {
        expect(getPhotosToCheck(decided(status), earlier('file-selfie-2')).documents).toEqual([]);
      },
    );

    it('has its portrait compared again after the selfie was replaced', () => {
      expect(getPhotosToCheck(decided('approved'), earlier('file-selfie-1')).documents).toEqual([
        {
          documentId: 'passport~passport',
          scope: 'face',
          front: 'file-passport',
          back: undefined,
          earlierReading: earlier('file-selfie-1').documents[0]?.reading,
        },
      ]);
    });

    it('keeps saying that a document was never read when only its portrait is compared', () => {
      const unread = (flags: unknown) => ({
        documents: [
          { documentId: 'passport~passport', photos: { selfie: 'file-selfie-1' }, flags },
        ],
      });
      const earlierFlags = (identityChecks?: unknown) =>
        getPhotosToCheck(decided('approved'), identityChecks).documents[0]?.earlierFlags;

      expect(earlierFlags(unread(['automatic-checks-not-run']))).toEqual([
        'automatic-checks-not-run',
      ]);
      // What was said about the old selfie is not carried over.
      expect(earlierFlags(unread(['photo-not-usable', 'face-does-not-match']))).toEqual([
        'photo-not-usable',
      ]);
      expect(earlierFlags(unread('x'))).toEqual(['automatic-checks-not-run']);
      expect(earlierFlags()).toEqual(['automatic-checks-not-run']);
      expect(earlierFlags(earlier('file-selfie-1'))).toBeUndefined();
    });

    it('has its portrait compared when nothing says which selfie it was compared with', () => {
      expect(getPhotosToCheck(decided('approved')).documents).toEqual([
        expect.objectContaining({ scope: 'face', earlierReading: undefined }),
      ]);
      expect(
        getPhotosToCheck(decided('approved'), { documents: ['x', { documentId: 7 }] }).documents,
      ).toEqual([expect.objectContaining({ scope: 'face' })]);
    });
  });

  it.each([undefined, null, 'documents', [null, 'x', { pages: 'none' }]])(
    'finds nothing in %p',
    documents => {
      expect(getPhotosToCheck(documents)).toEqual({ selfie: undefined, documents: [] });
    },
  );
});

describe('isSamePhotos', () => {
  const documents = [{ id: 'passport~passport', pages: [page('front'), page('selfie')] }];

  it('holds for two looks at an unchanged case', () => {
    expect(isSamePhotos(getPhotosToCheck(documents), getPhotosToCheck(documents))).toBe(true);
  });

  it.each([
    ['another front', [{ id: 'passport~passport', pages: [page('front', 'x'), page('selfie')] }]],
    ['another selfie', [{ id: 'passport~passport', pages: [page('front'), page('selfie', 'x')] }]],
    ['a back', [{ id: 'passport~passport', pages: [page('front'), page('back'), page('selfie')] }]],
    [
      'a decision',
      [
        {
          id: 'passport~passport',
          decision: { status: 'approved' },
          pages: [page('front'), page('selfie')],
        },
      ],
    ],
    ['no documents', []],
  ])('does not hold once the case has %s', (_, changed) => {
    expect(isSamePhotos(getPhotosToCheck(documents), getPhotosToCheck(changed))).toBe(false);
  });
});
