const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const SELFIE_SIDE = 'selfie';

/** Which side of what each stored page shows, as the verification page names them. */
const getPageSides = (documents: unknown) =>
  (Array.isArray(documents) ? documents : [])
    .flatMap(document =>
      isRecord(document) && Array.isArray(document.pages) ? document.pages : [],
    )
    .filter(
      (page): page is Record<string, unknown> =>
        isRecord(page) && typeof page.ballerineFileId === 'string',
    )
    .map(page => (isRecord(page.metadata) ? page.metadata.side : undefined));

/**
 * Whether a case holds what a verification needs before it can be handed in: at least one photo
 * of an identity document and exactly one selfie. Without both there is nothing to compare,
 * and with two selfies it would be the person's choice which one is compared.
 */
export const isCompleteSubmission = (documents: unknown) => {
  const sides = getPageSides(documents);

  return (
    sides.filter(side => side === SELFIE_SIDE).length === 1 &&
    sides.some(side => side !== SELFIE_SIDE)
  );
};
