import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IStoreData } from '../../contexts/app-state';
import { verifyDocuments } from './index';
import { isSubmissionMarker, SUBMISSION_MARKER } from './submission-marker';

const PHOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const realFetch = globalThis.fetch;
const RealFormData = globalThis.FormData;

// jsdom's FormData rejects the Blob that Node provides in tests; only the fields matter here.
class FormFields {
  private fields = new Map<string, unknown>();

  append(name: string, value: unknown) {
    this.fields.set(name, value);
  }

  get(name: string) {
    return this.fields.get(name);
  }
}

const submission = {
  selfie: PHOTO,
  docs: [
    {
      type: 'passport',
      kind: 'passport',
      metadata: {},
      pages: [{ side: 'front', base64: PHOTO }],
    },
  ],
} as unknown as IStoreData;

interface IRequest {
  method: string;
  path: string;
  category?: string;
  type?: string;
}

interface IStoredDocument {
  id: string;
  category: string;
  type: string;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('sending the photos', () => {
  let requests: IRequest[];
  let failing: (request: IRequest) => boolean;
  // The documents of this case, as the API lists them.
  let stored: IStoredDocument[];
  // "category/type" of the documents in an earlier case of the same person. The API refuses
  // them here as well, but does not list them.
  let heldByEarlierCase: string[];
  // Whether replacing a document stores it as a new one, as for a document sent back by a
  // reviewer.
  let replacingCreatesDocument: boolean;

  // The documents API, as far as the flow uses it.
  const answer = (request: IRequest) => {
    if (failing(request)) return json(500, {});
    if (request.path === '/user') return json(200, { id: 'end-user' });
    if (request.method === 'PATCH') return json(200, {});
    if (request.method === 'GET' && request.path === '/documents') return json(200, stored);

    if (request.method === 'POST') {
      const { category = '', type = '' } = request;
      const taken =
        heldByEarlierCase.includes(`${category}/${type}`) ||
        stored.some(document => document.category === category && document.type === type);

      if (taken) return json(409, {});

      const document = { id: `document-${stored.length + 1}`, category, type };

      stored.push(document);

      return json(201, document);
    }

    const storedId = request.path.replace('/documents/', '');
    const id =
      request.method === 'PUT' && replacingCreatesDocument ? `${storedId}-replaced` : storedId;

    return json(200, { id, files: [{ fileId: `file-of-${id}` }] });
  };

  beforeEach(() => {
    requests = [];
    failing = () => false;
    stored = [];
    heldByEarlierCase = [];
    replacingCreatesDocument = false;
    vi.stubGlobal('FormData', FormFields);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const body = init?.body instanceof FormFields ? init.body : undefined;
        const request: IRequest = {
          method: init?.method ?? 'GET',
          path: new URL(String(input)).pathname.replace('/api/v1/collection-flow', ''),
          category: body?.get('category')?.toString(),
          type: body?.get('type')?.toString(),
        };

        requests.push(request);

        return Promise.resolve(answer(request));
      }),
    );
  });

  afterEach(() => {
    vi.stubGlobal('fetch', realFetch);
    vi.stubGlobal('FormData', RealFormData);
  });

  const writes = () =>
    requests
      .filter(request => request.method !== 'GET')
      .map(request => [request.method, request.path, request.category].filter(Boolean).join(' '));
  const markers = () => stored.filter(isSubmissionMarker);

  it('marks the submission as complete only after everything else is stored', async () => {
    await verifyDocuments(submission);

    expect(writes().slice(0, 2).sort()).toEqual([
      'POST /documents passport',
      'POST /documents selfie',
    ]);
    expect(writes().slice(2)).toEqual([
      'PATCH /sync/context',
      `POST /documents ${SUBMISSION_MARKER.category}`,
    ]);
    expect(requests[requests.length - 1]).toMatchObject({
      category: SUBMISSION_MARKER.category,
      type: SUBMISSION_MARKER.type,
    });
    expect(stored.map(document => document.type).sort()).toEqual([
      'complete',
      'passport_front',
      'selfie',
    ]);
  });

  it('leaves the submission unmarked when a photo cannot be stored', async () => {
    failing = request => request.category === 'selfie';

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error uploading/);
    expect(writes()).not.toContain('PATCH /sync/context');
    expect(markers()).toEqual([]);
  });

  it('leaves the submission unmarked when the case cannot be updated', async () => {
    failing = request => request.method === 'PATCH';

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error patching/);
    expect(markers()).toEqual([]);
  });

  it('fails when the marker cannot be stored', async () => {
    failing = request => request.category === SUBMISSION_MARKER.category;

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error completing/);
  });

  it('replaces the photos and keeps the one marker when everything is sent again', async () => {
    await verifyDocuments(submission);
    requests = [];

    await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-/);

    expect(
      writes()
        .filter(write => write.startsWith('PUT'))
        .sort(),
    ).toEqual(['PUT /documents/document-1', 'PUT /documents/document-2']);
    expect(stored).toHaveLength(3);
    expect(markers()).toHaveLength(1);
  });

  it('uses the new file when replacing a photo stores it as a new document', async () => {
    await verifyDocuments(submission);
    replacingCreatesDocument = true;

    await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-\d-replaced$/);
  });

  describe('for a person who was verified before', () => {
    beforeEach(() => {
      heldByEarlierCase = ['selfie/selfie', 'passport/passport_front', 'submission/complete'];
    });

    it('stores the photos and the marker in this case', async () => {
      await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-/);

      expect(stored.map(document => document.type.replace(/@.+$/, '@')).sort()).toEqual([
        'complete@',
        'passport_front@',
        'selfie@',
      ]);
      // The page reads "submitted" from this case's own marker.
      expect(markers()).toHaveLength(1);
      // Nothing of the earlier case is replaced.
      expect(writes().filter(write => write.startsWith('PUT'))).toEqual([]);
    });

    it('does not report the submission as complete when the marker cannot be stored here', async () => {
      failing = request =>
        request.category === SUBMISSION_MARKER.category && Boolean(request.type?.includes('@'));

      await expect(verifyDocuments(submission)).rejects.toThrow(/Error completing/);
      expect(markers()).toEqual([]);
    });

    it('reuses what it stored when everything is sent again', async () => {
      await verifyDocuments(submission);
      requests = [];
      await verifyDocuments(submission);

      expect(stored).toHaveLength(3);
      expect(markers()).toHaveLength(1);
      expect(writes().filter(write => write.startsWith('PUT'))).toHaveLength(2);
    });
  });
});
