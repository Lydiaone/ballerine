import { compareNames, isSimilarWord, NameMatch, toZoneWords } from './name-match';

const written = (lastName: string, firstName: string) => ({ lastName, firstName });

describe('toZoneWords', () => {
  it('writes a name the way a machine-readable zone does', () => {
    expect(toZoneWords('Öztürk')).toEqual(['OZTURK']);
    expect(toZoneWords("O'Brien-Smith")).toEqual(['OBRIEN', 'SMITH']);
    expect(toZoneWords('Işık  İnci')).toEqual(['ISIK', 'INCI']);
    expect(toZoneWords('Straße')).toEqual(['STRASSE']);
  });

  it('brings the one-letter and two-letter forms of a letter to the same word', () => {
    expect(toZoneWords('Müller')).toEqual(toZoneWords('MUELLER'));
    expect(toZoneWords('Søren')).toEqual(toZoneWords('SOEREN'));
    expect(toZoneWords('Åse')).toEqual(toZoneWords('AASE'));
  });

  it('has no words for a name in an alphabet the zone does not write', () => {
    expect(toZoneWords('Дениз')).toBeUndefined();
    expect(toZoneWords('李')).toBeUndefined();
  });

  it('takes anything that is not text as no name', () => {
    expect(toZoneWords(undefined)).toEqual([]);
    expect(toZoneWords({ name: 'x' })).toEqual([]);
  });
});

describe('compareNames', () => {
  it('matches the same name written with and without marks', () => {
    expect(
      compareNames({ firstName: 'Deniz', lastName: 'Öztürk' }, written('OZTURK', 'DENIZ')),
    ).toBe(NameMatch.MATCH);
  });

  it('finds another person’s name', () => {
    expect(
      compareNames({ firstName: 'Deniz', lastName: 'Ozturk' }, written('KAYA', 'MUSTAFA')),
    ).toBe(NameMatch.MISMATCH);
  });

  it('is not sure about another first name under the same last name', () => {
    expect(
      compareNames({ firstName: 'Deniz', lastName: 'Ozturk' }, written('OZTURK', 'MUSTAFA')),
    ).toBe(NameMatch.UNCERTAIN);
  });

  it.each([
    ['Dmitry', 'Ivanov', 'IVANOV', 'DMITRII'],
    ['Yulia', 'Ivanova', 'IVANOVA', 'IULIIA'],
    ['Alexander', 'Petrov', 'PETROV', 'ALEKSANDR'],
    ['Mohamed', 'Rahman', 'RAHMAN', 'MUHAMMAD'],
    ['Alex', 'Smith', 'SMITH', 'ALEXANDER'],
    ['J.', 'Smith', 'SMITH', 'JOHN'],
    ['Juan', 'de la Cruz', 'DELA CRUZ', 'JUAN'],
    ['John', 'Smith Jr.', 'SMITH', 'JOHN'],
  ])('does not call %s %s another person than %s %s', (firstName, lastName, onLast, onFirst) => {
    expect(compareNames({ firstName, lastName }, written(onLast, onFirst))).not.toBe(
      NameMatch.MISMATCH,
    );
  });

  it('is not sure when the zone cut the given names off altogether', () => {
    expect(
      compareNames(
        { firstName: 'Maria', lastName: 'Rodriguez Fernandez de la Fuente' },
        written('RODRIGUEZ FERNANDEZ DE LA FUEN', ''),
      ),
    ).toBe(NameMatch.UNCERTAIN);
  });

  it('reads the forms some countries write for Ñ and Ü', () => {
    expect(compareNames({ firstName: 'Ana', lastName: 'Muñoz' }, written('MUNXXOZ', 'ANA'))).toBe(
      NameMatch.MATCH,
    );
  });

  it('accepts middle names on the document that the product does not know', () => {
    expect(
      compareNames({ firstName: 'Anna', lastName: 'Eriksson' }, written('ERIKSSON', 'ANNA MARIA')),
    ).toBe(NameMatch.MATCH);
  });

  it('asks only for the first of several given first names', () => {
    expect(
      compareNames({ firstName: 'Anna Lena', lastName: 'Eriksson' }, written('ERIKSSON', 'ANNA')),
    ).toBe(NameMatch.MATCH);
  });

  it('asks for every word of the last name', () => {
    expect(
      compareNames(
        { firstName: 'Maria', lastName: 'Garcia Lopez' },
        written('GARCIA LOPEZ', 'MARIA'),
      ),
    ).toBe(NameMatch.MATCH);
    expect(
      compareNames({ firstName: 'Maria', lastName: 'Garcia Lopez' }, written('GARCIA', 'MARIA')),
    ).toBe(NameMatch.UNCERTAIN);
  });

  it('finds the names wherever the document puts them', () => {
    expect(compareNames({ firstName: 'Wei', lastName: 'Zhang' }, written('ZHANG WEI', ''))).toBe(
      NameMatch.MATCH,
    );
  });

  it('forgives one misread letter in a word of four letters or more, and none in a shorter one', () => {
    expect(
      compareNames({ firstName: 'Mustafa', lastName: 'Kaya' }, written('KAYA', 'MUSTAFE')),
    ).toBe(NameMatch.MATCH);
    expect(compareNames({ firstName: 'Ali', lastName: 'Kaya' }, written('KAYA', 'ALA'))).toBe(
      NameMatch.UNCERTAIN,
    );
  });

  it('forgives two different letters in a long word, as two spellings of one name have', () => {
    expect(
      compareNames({ firstName: 'Mohammed', lastName: 'Rahman' }, written('RAHMAN', 'MUHAMMAD')),
    ).toBe(NameMatch.MATCH);
  });

  it('accepts a last word the zone cut short', () => {
    expect(
      compareNames(
        { firstName: 'Christopher', lastName: 'Papadopoulos' },
        written('PAPADOPOULOS', 'CHRISTOP'),
      ),
    ).toBe(NameMatch.MATCH);
    expect(
      compareNames(
        { firstName: 'Christopher', lastName: 'Papadopoulos' },
        written('PAPADOP', 'CHRISTOPHER'),
      ),
    ).toBe(NameMatch.UNCERTAIN);
  });

  it('says so when the product gave no name', () => {
    expect(compareNames({}, written('KAYA', 'MUSTAFA'))).toBe(NameMatch.NOT_GIVEN);
    expect(compareNames({ firstName: ' ', lastName: '' }, written('KAYA', 'MUSTAFA'))).toBe(
      NameMatch.NOT_GIVEN,
    );
    expect(compareNames({}, {})).toBe(NameMatch.NOT_GIVEN);
  });

  it('is not sure about a name given in another alphabet, which it cannot compare', () => {
    expect(
      compareNames({ firstName: 'Дениз', lastName: 'Ozturk' }, written('OZTURK', 'DENIZ')),
    ).toBe(NameMatch.UNCERTAIN);
    expect(compareNames({ lastName: 'Иванова' }, written('KAYA', 'MUSTAFA'))).toBe(
      NameMatch.UNCERTAIN,
    );
  });

  it('never calls a name with a word of one or two letters another person’s', () => {
    // The same Korean and Chinese surnames are spelled Lee, Yi, Li, Ng, Wu...
    expect(compareNames({ firstName: 'Kevin', lastName: 'Lee' }, written('YI', 'JUNHO'))).toBe(
      NameMatch.UNCERTAIN,
    );
    expect(compareNames({ firstName: 'Anna', lastName: 'Ng' }, written('WU', 'MEILING'))).toBe(
      NameMatch.UNCERTAIN,
    );
  });

  it.each([
    ['Dmitry', 'DMITRII'],
    ['Yulia', 'IULIIA'],
    ['Evgeny', 'EVGENII'],
    ['Alexander', 'ALEKSANDR'],
    ['Mohamed', 'MUHAMMAD'],
    ['Alex', 'ALEXANDER'],
  ])('takes %s and %s for two spellings of one name', (given, onDocument) => {
    expect(isSimilarWord(toZoneWords(given)![0]!, onDocument)).toBe(true);
    // With nothing else in common: the surname is another one.
    expect(
      compareNames({ firstName: given, lastName: 'Karlsson' }, written('IVANOV', onDocument)),
    ).toBe(NameMatch.UNCERTAIN);
  });

  it('does not take two different names for spellings of one', () => {
    for (const [given, onDocument] of [
      ['DENIZ', 'MUSTAFA'],
      ['OZTURK', 'KAYA'],
      ['SMITH', 'JONES'],
      ['ANNA', 'OLGA'],
    ] as const) {
      expect(isSimilarWord(given, onDocument)).toBe(false);
    }
  });

  it('compares what was given when only one part of the name was', () => {
    expect(compareNames({ lastName: 'Kaya' }, written('KAYA', 'MUSTAFA'))).toBe(NameMatch.MATCH);
    expect(compareNames({ firstName: 'Deniz' }, written('KAYA', 'MUSTAFA'))).toBe(
      NameMatch.MISMATCH,
    );
  });

  it('is not sure when no name was read from the document, and does not call it another one', () => {
    expect(compareNames({ firstName: 'Deniz', lastName: 'Ozturk' }, {})).toBe(NameMatch.UNCERTAIN);
    expect(compareNames({ firstName: 'Deniz', lastName: 'Ozturk' }, written('', ' '))).toBe(
      NameMatch.UNCERTAIN,
    );
  });

  it('calls a name with nothing in common another person’s, in whatever order it is given', () => {
    expect(
      compareNames({ firstName: 'Ozturk', lastName: 'Deniz' }, written('KAYA', 'MUSTAFA')),
    ).toBe(NameMatch.MISMATCH);
    expect(compareNames({ firstName: 'Liz', lastName: 'Smith' }, written('JONES', 'MARY'))).toBe(
      NameMatch.MISMATCH,
    );
  });
});
