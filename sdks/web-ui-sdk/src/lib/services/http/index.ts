import { IDocument, ISelectedParams, IStoreData } from '../../contexts/app-state';
import { IPageSide } from '../../contexts/app-state/types';
import { IDocumentVerificationResponse } from './types';
import {
  getAuthorizationHeader,
  getCurrentUserEndpoint,
  getUpdateContextEndpoint,
  getUploadFileEndpoint,
  getVerificationStatusEndpoint,
} from '../../contexts/configuration/getters';
import { AnyRecord } from '../../../types';
import { createOwnDocumentType, hasDocumentType } from './document-type';
import { createMarkerFile, SUBMISSION_MARKER } from './submission-marker';

export const generateParams = (data: IDocumentVerificationResponse): ISelectedParams => {
  const params: ISelectedParams = { sync: true };

  Object.keys(data).forEach(key => {
    params[key] = data[key as keyof IDocumentVerificationResponse] as string;
  });

  return params;
};

const staticHeaders = {
  mode: 'no-cors',
};

const httpPatch = async <TResponse>(url: string, body: AnyRecord) => {
  const init = {
    method: 'PATCH',
    headers: {
      Authorization: getAuthorizationHeader(),
      'Content-Type': 'application/json',
      ...staticHeaders,
    },
    body: JSON.stringify(body),
  };

  const response = await fetch(url, init);

  if (!response.ok) {
    throw new Error(
      `Error patching ${url}. http code: ${response.status}, ${response.statusText}.`,
    );
  }

  return (await response.json()) as Promise<TResponse>;
};

const httpGet = async (url: string) => {
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: getAuthorizationHeader(),
    },
  });

  if (!response.ok) {
    throw new Error(
      `Error fetching ${url}. http code: ${response.status}, ${response.statusText}.`,
    );
  }

  return response.json();
};

export const getVerificationStatus = async (_endUserId: string) => {
  const verificationId = localStorage.getItem('verificationId') as string;
  const endpointUrl = getVerificationStatusEndpoint({ verificationId });

  // TODO: Enter a validation step here that would infer the response's type
  return httpGet(endpointUrl) as Promise<IDocumentVerificationResponse>;
};

const base64ToBlob = (dataURI: string) => {
  const splitDataURI = dataURI.split(',');
  const byteString =
    splitDataURI[0].indexOf('base64') >= 0 ? atob(splitDataURI[1]) : decodeURI(splitDataURI[1]);
  const mimeString = splitDataURI[0].split(':')[1].split(';')[0];

  const ia = new Uint8Array(byteString.length);

  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }

  return new Blob([ia], { type: mimeString });
};

const createDocument = (
  {
    metadata,
    type,
    kind,
  }: {
    metadata: Record<string, string>;
    type: string;
    kind?: string;
  },
  pages: { ballerineFileId: string; metadata: { side: string } }[],
) => ({
  metadata,
  type,
  category: kind,
  properties: {},
  issuingVersion: 1,
  version: 1,
  issuer: {
    country: 'ZZ',
  },
  pages,
});

const updateContext = async (context: Record<string, unknown>) => {
  return await httpPatch(getUpdateContextEndpoint(), { context });
};

interface IUploadedDocument {
  id: string;
  category: string;
  type: string;
  files?: Array<{ fileId: string }>;
}

interface IPageUploadFields {
  category: string;
  type: string;
  documentType: 'document' | 'selfie';
  documentVariant: 'front' | 'back' | 'other';
}

// The collection-flow documents API stores one file per document and allows a single
// document per category and type, so every page is uploaded as its own document.
const getPageUploadFields = (doc: IDocument, side: IPageSide): IPageUploadFields => {
  if (side === 'selfie') {
    return { category: 'selfie', type: 'selfie', documentType: 'selfie', documentVariant: 'other' };
  }

  return {
    category: doc.kind ?? doc.type,
    type: `${doc.type}_${side}`,
    documentType: 'document',
    documentVariant: side,
  };
};

const getEndUserId = async () => {
  const { id } = (await httpGet(getCurrentUserEndpoint())) as { id: string };

  return id;
};

const sendDocumentForm = async (method: 'POST' | 'PUT', url: string, body: FormData) => {
  return await fetch(url, {
    method,
    headers: { Authorization: getAuthorizationHeader() },
    body,
  });
};

const createDocumentForm = ({
  endUserId,
  fields,
  type,
  file,
  fileName,
}: {
  endUserId: string;
  fields: IPageUploadFields;
  type: string;
  file: Blob;
  fileName: string;
}) => {
  const formData = new FormData();

  formData.append('file', file, fileName);
  formData.append('category', fields.category);
  formData.append('type', type);
  // Text fields are JSON-parsed by the API, and issuingVersion must remain a string.
  formData.append('issuingVersion', JSON.stringify('1'));
  formData.append('issuingCountry', 'ZZ');
  formData.append('version', '1');
  formData.append('status', 'provided');
  formData.append('properties', '{}');
  formData.append('endUserId', endUserId);
  formData.append('documentType', fields.documentType);
  formData.append('documentVariant', fields.documentVariant);
  formData.append('page', '1');

  return formData;
};

/**
 * Stores a file as a document of this case and returns the document's id.
 *
 * The API refuses a category and type it already holds (409). That is either this case's own
 * document from an earlier attempt, which is then reused, or a document of an earlier case of
 * the same person, which this case cannot see: the API allows a category and type once per
 * person, not once per case. The document is then stored under a type of its own.
 */
const storeDocument = async ({
  endUserId,
  fields,
  file,
  fileName,
  failure,
  replaceStored,
}: {
  endUserId: string;
  fields: IPageUploadFields;
  file: Blob;
  fileName: string;
  /** Starts the error message, for example "Error uploading selfie.jpeg". */
  failure: string;
  /** Whether a document stored by an earlier attempt gets this file, or is left as it is. */
  replaceStored: boolean;
}): Promise<string> => {
  // Resolved here, not when this module loads, so a backend URL set by flows.init() is used.
  const uploadFileEndpoint = getUploadFileEndpoint();
  const send = (type: string) =>
    sendDocumentForm(
      'POST',
      uploadFileEndpoint,
      createDocumentForm({ endUserId, fields, type, file, fileName }),
    );
  let response = await send(fields.type);

  if (response.status === 409) {
    const documents = (await httpGet(uploadFileEndpoint)) as IUploadedDocument[];
    const storedDocument = documents.find(
      document => document.category === fields.category && hasDocumentType(document, fields.type),
    );

    if (storedDocument && !replaceStored) return storedDocument.id;

    if (storedDocument) {
      const reuploadFormData = new FormData();

      reuploadFormData.append('file', file, fileName);
      reuploadFormData.append('documentType', fields.documentType);
      reuploadFormData.append('documentVariant', fields.documentVariant);
      reuploadFormData.append('page', '1');

      const reuploadResponse = await sendDocumentForm(
        'PUT',
        `${uploadFileEndpoint}/${storedDocument.id}`,
        reuploadFormData,
      );

      if (!reuploadResponse.ok) {
        throw new Error(
          `${failure}: replacing the stored file failed. http code: ${reuploadResponse.status}, ${reuploadResponse.statusText}.`,
        );
      }

      // Replacing a document that a reviewer sent back stores it as a new document.
      const replaced = (await reuploadResponse.json().catch(() => undefined)) as
        | { id?: string }
        | undefined;

      return replaced?.id ?? storedDocument.id;
    }

    response = await send(createOwnDocumentType(fields.type));
  }

  if (!response.ok) {
    throw new Error(`${failure}. http code: ${response.status}, ${response.statusText}.`);
  }

  const { id } = (await response.json()) as { id: string };

  return id;
};

const uploadPage = async ({
  endUserId,
  fields,
  file,
  fileName,
}: {
  endUserId: string;
  fields: IPageUploadFields;
  file: Blob;
  fileName: string;
}): Promise<string> => {
  const documentId = await storeDocument({
    endUserId,
    fields,
    file,
    fileName,
    failure: `Error uploading ${fileName}`,
    replaceStored: true,
  });
  const document = (await httpGet(`${getUploadFileEndpoint()}/${documentId}`)) as IUploadedDocument;
  const fileId = document.files?.[0]?.fileId;

  if (!fileId) {
    throw new Error(`Error uploading ${fileName}: no file was stored for document ${documentId}.`);
  }

  return fileId;
};

// Stored last, so it exists only when everything before it succeeded.
const markSubmitted = async (endUserId: string) => {
  await storeDocument({
    endUserId,
    fields: { ...SUBMISSION_MARKER, documentType: 'document', documentVariant: 'other' },
    file: createMarkerFile(),
    fileName: 'submitted.png',
    failure: 'Error completing the submission',
    replaceStored: false,
  });
};

export const verifyDocuments = async (data: IStoreData): Promise<string> => {
  // The selfie is sent as an extra page of the first document, as the KYC workflows expect.
  const docs = data.docs.map((doc, index) => ({
    ...doc,
    pages:
      index === 0 && data.selfie
        ? [...doc.pages, { side: 'selfie' as const, base64: data.selfie }]
        : doc.pages,
  }));

  const endUserId = await getEndUserId();

  const documents = await Promise.all(
    docs.map(async doc => {
      const pages = await Promise.all(
        doc.pages.map(async page => {
          const ballerineFileId = await uploadPage({
            endUserId,
            fields: getPageUploadFields(doc, page.side),
            file: base64ToBlob(page.base64 as string),
            fileName: `${doc.type}_${page.side}.jpeg`,
          });

          return { ballerineFileId, metadata: { side: page.side } };
        }),
      );

      return createDocument(doc, pages);
    }),
  );

  await updateContext({ documents });
  await markSubmitted(endUserId);

  const verificationId = documents[0].pages[0].ballerineFileId;
  localStorage.setItem('verificationId', verificationId);

  return verificationId;
};
