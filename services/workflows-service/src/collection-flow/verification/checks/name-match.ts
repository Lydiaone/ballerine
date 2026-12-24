/**
 * Whether the name a product gave for a person is the name on their document.
 *
 * The document's name comes from its machine-readable zone, which writes names in the letters
 * A to Z only (ICAO 9303): "Müller" is MULLER or MUELLER there, "Øster" OSTER or OESTER, hyphens
 * become spaces, apostrophes are left out, and a long name is cut short. Both names are brought
 * to that alphabet before they are compared, and small differences are forgiven, since nothing
 * checks the name in the zone the way check digits check the dates and the number: a letter can
 * be misread.
 */

export const NameMatch = {
  MATCH: 'match',
  /**
   * Some of the name is on the document and some is not, or is spelled too differently. Also a
   * name that could not be compared at all: given in an alphabet the zone does not write, or
   * with no name read from the document to hold it against.
   */
  UNCERTAIN: 'uncertain',
  /** Nothing of the given name is on the document, not even roughly. */
  MISMATCH: 'mismatch',
  /** The product gave no name for the person. */
  NOT_GIVEN: 'not-given',
} as const;

export type TNameMatch = (typeof NameMatch)[keyof typeof NameMatch];

export interface IPersonName {
  firstName?: unknown;
  lastName?: unknown;
}

// Letters that do not come apart into a base letter and a mark.
const SPECIAL_LETTERS: Record<string, string> = {
  ß: 'SS',
  ẞ: 'SS',
  Æ: 'AE',
  æ: 'AE',
  Ø: 'OE',
  ø: 'OE',
  Œ: 'OE',
  œ: 'OE',
  Þ: 'TH',
  þ: 'TH',
  Ð: 'D',
  ð: 'D',
  Đ: 'D',
  đ: 'D',
  Ł: 'L',
  ł: 'L',
  ı: 'I',
  Ĳ: 'IJ',
  ĳ: 'IJ',
};

// The zone may write Ä, Ö, Ü and Å as one letter or two; both are brought to one. Some
// countries write Ñ and Ü as NXX and UXX instead.
const TWO_LETTER_FORMS: Array<[RegExp, string]> = [
  [/([AOUN])XX/g, '$1'],
  [/AE/g, 'A'],
  [/OE/g, 'O'],
  [/UE/g, 'U'],
  [/AA/g, 'A'],
];

/**
 * The words of a name in the zone's alphabet, or undefined when the name holds letters of
 * another alphabet, such as Cyrillic or Arabic, that cannot be compared with the zone.
 */
export const toZoneWords = (name: unknown): string[] | undefined => {
  if (typeof name !== 'string') return [];

  const latin = [...name]
    .map(character => SPECIAL_LETTERS[character] ?? character)
    .join('')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/['’`‘]/g, '')
    .replace(/[-<.,]/g, ' ');

  if (/[^A-Z\s]/.test(latin)) return undefined;

  return latin
    .split(/\s+/)
    .filter(Boolean)
    .map(word =>
      TWO_LETTER_FORMS.reduce((result, [form, letter]) => result.replace(form, letter), word),
    );
};

/** The number of single-letter changes between two words, up to a limit. */
const distance = (first: string, second: string) => {
  let previous = Array.from({ length: second.length + 1 }, (_, index) => index);

  for (let row = 1; row <= first.length; row++) {
    const current = [row];

    for (let column = 1; column <= second.length; column++) {
      current[column] = Math.min(
        previous[column]! + 1,
        current[column - 1]! + 1,
        previous[column - 1]! + (first[row - 1] === second[column - 1] ? 0 : 1),
      );
    }

    previous = current;
  }

  return previous[second.length]!;
};

// How many misread letters a word of this length may have.
const allowedDifference = (length: number) => (length >= 8 ? 2 : length >= 4 ? 1 : 0);

// A word cut short at the end of the zone still shows this many letters.
const MIN_CUT_LENGTH = 3;

const isSameWord = (given: string, written: string, isLastWritten: boolean) =>
  given === written ||
  distance(given, written) <= allowedDifference(Math.min(given.length, written.length)) ||
  (isLastWritten && written.length >= MIN_CUT_LENGTH && given.startsWith(written));

// Words as far apart as two spellings of one name can be: "Alexander" and ALEKSANDR, "Yulia"
// and IULIIA, "Alex" and ALEXANDER, an initial and the name it stands for.
export const isSimilarWord = (given: string, written: string) => {
  const shorter = Math.min(given.length, written.length);

  return (
    given.startsWith(written) ||
    written.startsWith(given) ||
    (shorter >= 3 && distance(given, written) <= Math.ceil(shorter / 2))
  );
};

// Too short to tell two spellings of one name from two names: "Lee" and YI, "Ng" and WU.
const MAX_SHORT_WORD = 2;

/**
 * Compares the name the product gave with the name read from the document's zone.
 *
 * A match: every word of the given last name, and the first word of the given first name, is
 * among the words on the document, in any of its name fields. Countries split names
 * differently, and a document often holds middle names the product does not know. Only the
 * last word on the document may be cut short.
 *
 * A mismatch: no word of the given name is on the document, not even in another spelling.
 * Everything in between is uncertain. The same name is spelled in more ways than can be listed
 * here (transliterations from other alphabets, names cut short, particles written together),
 * so only a name with nothing in common is called another person's, and never one with a word
 * of one or two letters on either side.
 */
export const compareNames = (given: IPersonName, written: IPersonName): TNameMatch => {
  const lastNames = toZoneWords(given.lastName);
  const firstNames = toZoneWords(given.firstName);
  // The zone writes the last name first and the given names after it.
  const writtenWords = [
    ...(toZoneWords(written.lastName) ?? []),
    ...(toZoneWords(written.firstName) ?? []),
  ];

  // Given, but in letters that cannot be held against the zone.
  if (!lastNames || !firstNames) return NameMatch.UNCERTAIN;

  const required = [...lastNames, ...firstNames.slice(0, 1)];

  if (!required.length) return NameMatch.NOT_GIVEN;

  if (!writtenWords.length) return NameMatch.UNCERTAIN;

  const lastIndex = writtenWords.length - 1;
  const isFound = (word: string) =>
    writtenWords.some((writtenWord, index) => isSameWord(word, writtenWord, index === lastIndex));

  if (required.every(isFound)) return NameMatch.MATCH;

  const givenWords = [...lastNames, ...firstNames];
  const hasSomethingInCommon = givenWords.some(word =>
    writtenWords.some(writtenWord => isSimilarWord(word, writtenWord)),
  );
  const hasShortWord = [...givenWords, ...writtenWords].some(word => word.length <= MAX_SHORT_WORD);

  return hasSomethingInCommon || hasShortWord ? NameMatch.UNCERTAIN : NameMatch.MISMATCH;
};
