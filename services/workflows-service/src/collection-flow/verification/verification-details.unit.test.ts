import { toVerificationDetails } from './verification-details';

const DOCUMENT_ID = 'passport~passport';

const read = {
  firstName: 'ANNA MARIA',
  lastName: 'ERIKSSON',
  documentNumber: 'L898902C3',
  dateOfBirth: '1974-08-12',
  expirationDate: '2032-04-15',
  nationality: 'UTO',
  issuingCountry: 'UTO',
  sex: 'F',
};

const checked = (entry: Record<string, unknown> = {}, automaticDecision?: unknown) => ({
  pluginsOutput: {
    identityChecks: {
      checkedAt: '2026-12-23T10:00:00.000Z',
      ...(automaticDecision ? { automaticDecision } : {}),
      documents: [
        {
          documentId: DOCUMENT_ID,
          checkedAt: '2026-12-23T10:00:00.000Z',
          flags: [],
          // As the checks keep it before it is stored: a side the document lacks is undefined.
          photos: { front: 'file-1', back: undefined, selfie: 'file-2' },
          hashes: { front: 'a'.repeat(64) },
          reading: { source: 'mrz', mrzFound: true, mrzValid: true, checks: [], leftOut: [] },
          readValues: read,
          face: { decision: 'match', similarity: 0.61, calibrated: true, model: 'm', issues: [] },
          ...entry,
        },
      ],
    },
  },
});

const passport = (document: Record<string, unknown> = {}) => ({
  id: DOCUMENT_ID,
  category: 'passport',
  type: 'passport',
  issuer: { country: 'ZZ' },
  pages: [
    { ballerineFileId: 'file-1', metadata: { side: 'front' } },
    { ballerineFileId: 'file-2', metadata: { side: 'selfie' } },
  ],
  properties: { ...read, isFaceMatching: true, automaticChecks: 'Nothing found' },
  ...document,
});

describe('toVerificationDetails', () => {
  it('gives what was read from the document, what was decided and what the checks found', () => {
    const details = toVerificationDetails({
      documents: [passport({ decision: { status: 'approved', comment: 'Decided automatically' } })],
      ...checked({}, { outcome: 'approve', reasons: [], decidedAt: '2026-12-23T10:00:00.000Z' }),
    });

    expect(details).toEqual({
      consent: null,
      importedFrom: null,
      automaticDecision: { outcome: 'approve', reasons: [], decidedAt: '2026-12-23T10:00:00.000Z' },
      documents: [
        {
          type: 'passport',
          ...read,
          correctedByReviewer: [],
          decision: { status: 'approved', reason: null },
          checks: {
            checkedAt: '2026-12-23T10:00:00.000Z',
            readFrom: 'mrz',
            machineReadableZoneValid: true,
            findings: [],
            face: { result: 'match', similarity: 0.61, calibrated: true },
          },
        },
      ],
    });
  });

  it('leaves out the photos, their fingerprints and how the case is kept', () => {
    const details = JSON.stringify(
      toVerificationDetails({ documents: [passport()], ...checked() }),
    );

    for (const kept of ['file-1', 'file-2', 'a'.repeat(64), 'pages', 'issuer', 'ZZ', DOCUMENT_ID]) {
      expect(details).not.toContain(kept);
    }
  });

  it('says null for what was not read', () => {
    const [document] = toVerificationDetails({
      documents: [passport({ properties: { firstName: 'ANNA', lastName: '' } })],
    }).documents;

    expect(document).toMatchObject({
      firstName: 'ANNA',
      lastName: null,
      dateOfBirth: null,
      documentNumber: null,
      decision: null,
      checks: null,
    });
  });

  it('gives a value as a reviewer corrected it, and names the field', () => {
    const [document] = toVerificationDetails({
      documents: [
        passport({
          properties: { ...read, lastName: 'Eriksson-Öztürk', automaticChecks: 'Nothing found' },
        }),
      ],
      ...checked(),
    }).documents;

    expect(document?.lastName).toBe('Eriksson-Öztürk');
    expect(document?.correctedByReviewer).toEqual(['lastName']);
  });

  describe('the fields a reviewer corrected', () => {
    // As the checks leave a document: with their findings next to what they read.
    const corrected = (properties: Record<string, unknown>, entry?: Record<string, unknown>) =>
      toVerificationDetails({
        documents: [passport({ properties: { automaticChecks: 'Nothing found', ...properties } })],
        ...checked(entry),
      }).documents[0]?.correctedByReviewer;

    it('are all the fields with a value when nothing was read from the photos', () => {
      expect(
        corrected({ firstName: 'Anna', dateOfBirth: '1974-08-12' }, { readValues: {} }),
      ).toEqual(['firstName', 'dateOfBirth']);
    });

    it('include a value that was read and taken out', () => {
      expect(corrected({ ...read, sex: '' })).toEqual(['sex']);
    });

    it('do not include a value typed in again as it was read', () => {
      expect(corrected({ ...read, firstName: ' ANNA MARIA ' })).toEqual([]);
    });

    it('are not known for a result stored without what was read', () => {
      expect(corrected({ ...read, lastName: 'X' }, { readValues: undefined })).toBeNull();
      expect(corrected({ ...read, lastName: 'X' }, { readValues: 'none' })).toBeNull();
    });

    it('are not known while the photos in the case are not the ones that were read', () => {
      expect(corrected(read, { photos: { front: 'file-0', selfie: 'file-2' } })).toBeNull();
    });

    it('are not known for a document handed in again with the photos it had', () => {
      // The hand-in emptied it, and the checks have not filled it again: it has no values, and
      // no reviewer took them out.
      const [document] = toVerificationDetails({
        documents: [passport({ properties: {} })],
        ...checked(),
      }).documents;

      expect(document).toMatchObject({ lastName: null, correctedByReviewer: null });
      expect(document?.checks).not.toBeNull();
    });

    it('are not known for a case without checks', () => {
      const [document] = toVerificationDetails({ documents: [passport()] }).documents;

      expect(document?.correctedByReviewer).toBeNull();
    });

    it('take a stored value that is not a text for one that was not read', () => {
      expect(corrected(read, { readValues: { ...read, firstName: { $ne: 1 } } })).toEqual([
        'firstName',
      ]);
    });
  });

  it('gives nothing that is not a short text as a value', () => {
    const [document] = toVerificationDetails({
      documents: [
        passport({
          properties: { firstName: { $ne: null }, lastName: 'x'.repeat(500), sex: 7 },
        }),
      ],
    }).documents;

    expect(document).toMatchObject({ firstName: null, sex: null });
    expect(document?.lastName).toHaveLength(128);
  });

  it('gives the reason of a rejection and of a request for new photos', () => {
    const { documents, automaticDecision } = toVerificationDetails({
      documents: [
        passport({
          decision: { status: 'rejected', rejectionReason: 'The document has expired' },
        }),
        passport({
          id: 'id_card~id_card',
          category: 'id_card',
          decision: {
            status: 'revision',
            revisionReason: 'Blurry image',
            rejectionReason: 'left from before',
          },
        }),
      ],
      ...checked(
        { flags: ['document-expired'] },
        { outcome: 'reject', reasons: ['document-expired'], decidedAt: '2026-12-23T10:00:00.000Z' },
      ),
    });

    expect(documents.map(({ decision }) => decision)).toEqual([
      { status: 'rejected', reason: 'The document has expired' },
      { status: 'revision', reason: 'Blurry image' },
    ]);
    expect(documents[0]?.checks?.findings).toEqual([
      { code: 'document-expired', description: 'The document has expired' },
    ]);
    // Checked under another document's id: none of this one's. And a decision made without a
    // look at every document of the case is not one about the case as it is.
    expect(documents[1]?.checks).toBeNull();
    expect(automaticDecision).toBeNull();
  });

  it('gives what the service decided on its own, with the findings behind it', () => {
    const { automaticDecision } = toVerificationDetails({
      documents: [passport()],
      ...checked(
        { flags: ['document-expired'] },
        { outcome: 'reject', reasons: ['document-expired'], decidedAt: '2026-12-23T10:00:00.000Z' },
      ),
    });

    expect(automaticDecision).toEqual({
      outcome: 'reject',
      reasons: [{ code: 'document-expired', description: 'The document has expired' }],
      decidedAt: '2026-12-23T10:00:00.000Z',
    });
  });

  describe('after the person sent new photos that are not checked yet', () => {
    const retake = { outcome: 'retake', reasons: ['face-does-not-match'], decidedAt: 'then' };
    const stale = checked(
      { flags: ['face-does-not-match'], face: { decision: 'no-match', similarity: 0.1 } },
      retake,
    );
    const page = (fileId: string, side: string) => ({
      ballerineFileId: fileId,
      metadata: { side },
    });

    it.each([
      ['every photo is new', [page('file-3', 'front'), page('file-4', 'selfie')]],
      ['the selfie is new', [page('file-1', 'front'), page('file-4', 'selfie')]],
      ['the document photo is new', [page('file-3', 'front'), page('file-2', 'selfie')]],
      [
        'a side was added',
        [page('file-1', 'front'), page('file-5', 'back'), page('file-2', 'selfie')],
      ],
      ['the selfie was taken away', [page('file-1', 'front')]],
    ])('says nothing of the earlier checks when %s', (_, pages) => {
      const details = toVerificationDetails({
        // As a resubmission leaves a document: its id, nothing read, nothing decided.
        documents: [passport({ pages, properties: {}, decision: undefined })],
        ...stale,
      });

      expect(details.documents[0]).toMatchObject({ firstName: null, decision: null, checks: null });
      expect(details.automaticDecision).toBeNull();
      expect(JSON.stringify(details)).not.toContain('no-match');
    });

    it('still gives them while the photos they were about are the ones in the case', () => {
      const details = toVerificationDetails({
        documents: [passport({ decision: { status: 'revision', revisionReason: 'Try again' } })],
        ...stale,
      });

      expect(details.documents[0]?.checks?.face).toMatchObject({ result: 'no-match' });
      expect(details.automaticDecision).toMatchObject({ outcome: 'retake' });
    });

    it('still gives them for a document with a page the checks do not look at', () => {
      const details = toVerificationDetails({
        documents: [
          passport({
            pages: [page('file-1', 'front'), page('file-9', 'other'), page('file-2', 'selfie')],
            decision: { status: 'rejected', rejectionReason: 'The selfie does not match' },
          }),
        ],
        ...stale,
      });

      expect(details.documents[0]?.checks?.face).toMatchObject({ result: 'no-match' });
      expect(details.automaticDecision).toMatchObject({ outcome: 'retake' });
    });

    it('takes a selfie kept in an entry of its own for the one that was compared', () => {
      const details = toVerificationDetails({
        documents: [
          passport({ pages: [page('file-1', 'front')] }),
          { id: 'selfie~selfie', category: 'selfie', pages: [page('file-2', 'selfie')] },
        ],
        ...checked(),
      });

      expect(details.documents).toHaveLength(1);
      expect(details.documents[0]?.checks?.face).toMatchObject({ result: 'match' });
    });
  });

  it('lists identity documents only: no entry that holds a selfie alone, or no photo', () => {
    const { documents } = toVerificationDetails({
      documents: [
        {
          id: 'voter_id~voter_id',
          category: 'voter_id',
          decision: { status: 'approved' },
          pages: [{ ballerineFileId: 'file-2', metadata: { side: 'selfie' } }],
        },
        { id: 'id_card~id_card', category: 'id_card', pages: [] },
        passport(),
      ],
      ...checked(),
    });

    expect(documents.map(({ type }) => type)).toEqual(['passport']);
  });

  it('gives the consent of the person, when there is one', () => {
    const consent = { givenAt: '2026-12-23T09:59:00.000Z', version: '2026-12-11' };

    expect(
      toVerificationDetails({ metadata: { consent, returnUrl: 'myapp://done' }, documents: [] }),
    ).toEqual({ consent, importedFrom: null, automaticDecision: null, documents: [] });
    expect(toVerificationDetails({ metadata: { consent: { version: 'x y' } } }).consent).toBeNull();
  });

  it.each([
    ['match', 'match'],
    ['no-match', 'no-match'],
    ['review', 'uncertain'],
    ['unusable', 'not-comparable'],
  ])('reports the face comparison %s as %s', (decision, result) => {
    const [document] = toVerificationDetails({
      documents: [passport()],
      ...checked({ face: { decision, similarity: 0.3, calibrated: false } }),
    }).documents;

    expect(document?.checks?.face).toEqual({ result, similarity: 0.3, calibrated: false });
  });

  it('says how the document was read, and whether its zone holds', () => {
    const readFrom = (reading: unknown) =>
      toVerificationDetails({ documents: [passport()], ...checked({ reading }) }).documents[0]
        ?.checks;

    expect(readFrom({ source: 'mrz', mrzFound: true, mrzValid: false })).toMatchObject({
      readFrom: 'mrz',
      machineReadableZoneValid: false,
    });
    expect(readFrom({ source: 'barcode', mrzFound: false, mrzValid: false })).toMatchObject({
      readFrom: 'barcode',
      machineReadableZoneValid: null,
    });
    expect(readFrom(undefined)).toMatchObject({ readFrom: null, machineReadableZoneValid: null });
    expect(readFrom(undefined)?.face).toEqual({
      result: 'match',
      similarity: 0.61,
      calibrated: true,
    });
  });

  it('leaves out what it does not know: a finding, a decision, an outcome, a face result', () => {
    const details = toVerificationDetails({
      documents: [passport({ decision: { status: 'escalated' } })],
      ...checked(
        { flags: ['document-expired', 'toString', 42], face: { decision: 'constructor' } },
        { outcome: 'postpone', reasons: [] },
      ),
    });

    expect(details.automaticDecision).toBeNull();
    expect(details.documents[0]).toMatchObject({
      decision: null,
      checks: { findings: [{ code: 'document-expired' }], face: null },
    });
  });

  it.each([undefined, null, 'text', [], {}, { documents: 'none' }, { documents: [null, 'x'] }])(
    'gives no documents for a case that holds %p',
    context => {
      expect(toVerificationDetails(context)).toEqual({
        consent: null,
        importedFrom: null,
        automaticDecision: null,
        documents: [],
      });
    },
  );

  describe('a verification taken over from another provider', () => {
    const importedFrom = {
      provider: 'shufti',
      reference: 'ref-1',
      decision: 'rejected',
      reason: 'Entire document is not visible',
      decidedAt: '2026-07-14T09:30:00.000Z',
      importedAt: '2026-12-27T12:00:00.000Z',
    };
    const imported = {
      metadata: { importedFrom },
      documents: [
        {
          id: 'id_card~id_card',
          category: 'id_card',
          properties: { ...read, automaticChecks: 'Not checked by this service.' },
          pages: [{ ballerineFileId: 'file-1', metadata: { side: 'front' } }],
          decision: { status: 'rejected', rejectionReason: 'Entire document is not visible' },
        },
      ],
    };

    it('names the provider and its reference, and has the decision of the provider', () => {
      const details = toVerificationDetails(imported);

      expect(details.importedFrom).toEqual(importedFrom);
      expect(details.documents[0]).toMatchObject({
        type: 'id_card',
        lastName: 'ERIKSSON',
        decision: { status: 'rejected', reason: 'Entire document is not visible' },
        // Nothing here looked at the photos.
        checks: null,
        correctedByReviewer: null,
      });
      expect(details.automaticDecision).toBeNull();
    });

    it.each([
      { provider: 'Shufti Pro', reference: 'ref-1' },
      { provider: 'shufti', reference: 'has spaces' },
      { provider: 'shufti' },
      'shufti',
    ])('takes %p for no record of an import', value => {
      expect(toVerificationDetails({ metadata: { importedFrom: value } }).importedFrom).toBeNull();
    });
  });
});
