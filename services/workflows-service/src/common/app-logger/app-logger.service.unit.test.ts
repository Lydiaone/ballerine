import { toFieldNames } from './app-logger.service';

describe('toFieldNames', () => {
  it('keeps the names of the fields and none of their values', () => {
    const logged = toFieldNames({
      state: { entity: { data: { firstName: 'Ada', documentNumber: 'L898902C3' } } },
      event: 'SUBMIT',
    });

    expect(logged).toEqual({ fields: ['state', 'event'] });
    expect(JSON.stringify(logged)).not.toMatch(/Ada|L898902C3|SUBMIT/);
  });

  it('gives nothing for what is not an object', () => {
    expect(toFieldNames(undefined)).toEqual({});
    expect(toFieldNames('Ada Lovelace')).toEqual({});
    expect(toFieldNames(['Ada'])).toEqual({});
  });
});
