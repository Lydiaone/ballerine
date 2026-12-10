// The documents API allows a category and type once per person, not once per case. A person's
// later case therefore stores its documents under a type with a suffix of its own, for example
// "selfie@m4x8k2a1".
const OWN_TYPE_SEPARATOR = '@';

export const createOwnDocumentType = (type: string) =>
  `${type}${OWN_TYPE_SEPARATOR}${Date.now().toString(36)}`;

/** Whether a stored document has the given type, with or without a suffix of its own. */
export const hasDocumentType = (document: { type?: string }, type: string) =>
  document.type === type || Boolean(document.type?.startsWith(`${type}${OWN_TYPE_SEPARATOR}`));
