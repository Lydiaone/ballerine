import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IStoreData } from '../../contexts/app-state';
import { verifyDocuments } from './index';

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
    if (request.path === '/submit') return json(200, { status: 'submitted', returnUrl: null });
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
  const handedIn = () => writes().filter(write => write === 'POST /submit');
  // An attempt that stores every photo and then fails to hand the verification in.
  const sendWithoutHandingIn = async () => {
    failing = request => request.path === '/submit';
    await expect(verifyDocuments(submission)).rejects.toThrow(/Error completing/);
    failing = () => false;
    requests = [];
  };

  it('hands the verification in only after everything else is stored', async () => {
    await verifyDocuments(submission);

    expect(writes().slice(0, 2).sort()).toEqual([
      'POST /documents passport',
      'POST /documents selfie',
    ]);
    expect(writes().slice(2)).toEqual(['PATCH /sync/context', 'POST /submit']);
    expect(stored.map(document => document.type).sort()).toEqual(['passport_front', 'selfie']);
  });

  it('does not hand the verification in when a photo cannot be stored', async () => {
    failing = request => request.category === 'selfie';

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error uploading/);
    expect(writes()).not.toContain('PATCH /sync/context');
    expect(handedIn()).toEqual([]);
  });

  it('does not hand the verification in when the case cannot be updated', async () => {
    failing = request => request.method === 'PATCH';

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error patching/);
    expect(handedIn()).toEqual([]);
  });

  it('fails when the verification cannot be handed in', async () => {
    failing = request => request.path === '/submit';

    await expect(verifyDocuments(submission)).rejects.toThrow(/Error completing/);
  });

  it('replaces the photos when everything is sent again', async () => {
    await sendWithoutHandingIn();

    await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-/);

    expect(
      writes()
        .filter(write => write.startsWith('PUT'))
        .sort(),
    ).toEqual(['PUT /documents/document-1', 'PUT /documents/document-2']);
    expect(stored).toHaveLength(2);
    expect(handedIn()).toHaveLength(1);
  });

  it('uses the new file when replacing a photo stores it as a new document', async () => {
    await sendWithoutHandingIn();
    replacingCreatesDocument = true;

    await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-\d-replaced$/);
  });

  describe('for a person who was verified before', () => {
    beforeEach(() => {
      heldByEarlierCase = ['selfie/selfie', 'passport/passport_front'];
    });

    it('stores the photos in this case under types of its own', async () => {
      await expect(verifyDocuments(submission)).resolves.toMatch(/^file-of-document-/);

      expect(stored.map(document => document.type.replace(/@.+$/, '@')).sort()).toEqual([
        'passport_front@',
        'selfie@',
      ]);
      // Nothing of the earlier case is replaced.
      expect(writes().filter(write => write.startsWith('PUT'))).toEqual([]);
      expect(handedIn()).toHaveLength(1);
    });

    it('reuses what it stored when everything is sent again', async () => {
      await sendWithoutHandingIn();
      await verifyDocuments(submission);

      expect(stored).toHaveLength(2);
      expect(writes().filter(write => write.startsWith('PUT'))).toHaveLength(2);
    });
  });
});
