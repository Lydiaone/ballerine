import { getConsent, withConsent } from './consent';

describe('consent', () => {
  const consent = { givenAt: '2026-12-11T12:00:00.000Z', version: '2026-12-11' };

  it('is read back from where it is kept', () => {
    expect(getConsent(withConsent({ documents: [] }, consent))).toEqual(consent);
  });

  it('keeps the rest of the context and its metadata', () => {
    expect(withConsent({ documents: [1], metadata: { returnUrl: 'x' } }, consent)).toEqual({
      documents: [1],
      metadata: { returnUrl: 'x', consent },
    });
  });

  it.each([
    ['no context', undefined],
    ['no metadata', { documents: [] }],
    ['no consent', { metadata: {} }],
    ['no time', { metadata: { consent: { version: '1' } } }],
    ['a time that is no time', { metadata: { consent: { givenAt: 'soon', version: '1' } } }],
    ['no version', { metadata: { consent: { givenAt: consent.givenAt } } }],
    [
      'a version of another shape',
      { metadata: { consent: { givenAt: consent.givenAt, version: 'Yes, <b>all</b>' } } },
    ],
  ])('is not there with %s', (_name, context) => {
    expect(getConsent(context)).toBeUndefined();
  });
});
