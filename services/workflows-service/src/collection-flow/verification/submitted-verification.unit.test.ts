import { isCompleteSubmission } from './submitted-verification';

const page = (side: string) => ({ ballerineFileId: `file-${side}`, metadata: { side } });

describe('isCompleteSubmission', () => {
  it('accepts a document photo and a selfie', () => {
    expect(isCompleteSubmission([{ pages: [page('front'), page('selfie')] }])).toBe(true);
  });

  it('accepts the selfie in a document of its own', () => {
    expect(
      isCompleteSubmission([{ pages: [page('front'), page('back')] }, { pages: [page('selfie')] }]),
    ).toBe(true);
  });

  it.each([
    ['no documents', []],
    ['nothing at all', undefined],
    ['a selfie only', [{ pages: [page('selfie')] }]],
    ['a document only', [{ pages: [page('front'), page('back')] }]],
    ['two selfies', [{ pages: [page('front'), page('selfie')] }, { pages: [page('selfie')] }]],
    ['pages without a stored file', [{ pages: [{ metadata: { side: 'front' } }, page('selfie')] }]],
  ])('refuses %s', (_, documents) => {
    expect(isCompleteSubmission(documents)).toBe(false);
  });
});
