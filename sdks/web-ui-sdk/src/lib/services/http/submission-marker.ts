// The backend has no "submitted" state for a KYC case yet. Until it does, the flow stores this
// document as its very last write, after every photo is uploaded and the case's context is
// updated, and the verification page (src/hosted/) treats its presence as "submitted".
import { hasDocumentType } from './document-type';

export const SUBMISSION_MARKER = { category: 'submission', type: 'complete' } as const;

// The documents API only accepts documents with a file: a transparent 1x1 PNG.
const MARKER_FILE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export const createMarkerFile = () =>
  new Blob([Uint8Array.from(atob(MARKER_FILE_BASE64), character => character.charCodeAt(0))], {
    type: 'image/png',
  });

export const isSubmissionMarker = (document: { category?: string; type?: string }) =>
  document.category === SUBMISSION_MARKER.category &&
  hasDocumentType(document, SUBMISSION_MARKER.type);
