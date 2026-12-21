import { readFileSync } from 'fs';
import { join } from 'path';

import { jsonbDeepMerge } from './jsonb-deep-merge';

// Every expected result here came from the database function jsonb_deep_merge_with_options
// (plv8 3.1.7 on PostgreSQL 15) that jsonbDeepMerge replaces.
describe('jsonbDeepMerge', () => {
  it('merges arrays of objects by id', () => {
    expect(
      jsonbDeepMerge(
        { documents: [{ id: 'd1', status: 'new', pages: [1] }], a: 1 },
        { documents: [{ id: 'd1', status: 'approved' }, { id: 'd2' }] },
        'by_id',
      ),
    ).toEqual({ a: 1, documents: [{ id: 'd1', pages: [1], status: 'approved' }, { id: 'd2' }] });
  });

  it('changes one value and keeps the rest', () => {
    expect(
      jsonbDeepMerge({ language: 'en', tags: ['x', 'y'] }, { language: 'de' }, 'by_index'),
    ).toEqual({ language: 'de', tags: ['x', 'y'] });
  });

  it('concatenates or replaces arrays', () => {
    expect(jsonbDeepMerge({ a: [1, 2] }, { a: [3] }, 'concat')).toEqual({ a: [1, 2, 3] });
    expect(jsonbDeepMerge({ a: [1, 2] }, { a: [3] }, 'replace')).toEqual({ a: [3] });
  });

  it('keeps the quirks of the database function', () => {
    // Falsy entries past the end of the shorter array are dropped.
    expect(jsonbDeepMerge({ list: [0, '', { b: 1 }] }, { list: [] }, 'by_index')).toEqual({
      list: [{ b: 1 }],
    });
    // A string merged with an object spreads into its characters.
    expect(
      jsonbDeepMerge({ list: [{ id: 'a', x: 'ab' }] }, { list: [{ id: 'a', x: { y: 1 } }] }, 'by_id'),
    ).toEqual({ list: [{ id: 'a', x: { '0': 'a', '1': 'b', y: 1 } }] });
    // A value that is not an object or array arrives as a one-item array.
    expect(jsonbDeepMerge({ a: { b: [1] } }, 'x', 'by_index')).toEqual({ '0': 'x', a: { b: [1] } });
  });

  it('fails where the database function failed', () => {
    expect(() => jsonbDeepMerge({}, { c: [{ id: '' }] }, 'by_id')).toThrow(TypeError);
    expect(() => jsonbDeepMerge({ c: 5 }, { c: [1] }, 'by_index')).toThrow(RangeError);
  });

  it('leaves its inputs unchanged', () => {
    const current = { a: { b: 1 }, list: [{ id: 1, x: 1 }] };
    const update = { a: { c: 2 }, list: [{ id: 1, y: 2 }] };
    const before = JSON.stringify([current, update]);

    const merged = jsonbDeepMerge(current, update, 'by_id') as any;
    merged.a.b = 99;

    expect(JSON.stringify([current, update])).toBe(before);
  });

  // Random values recorded with their database results.
  const recorded = JSON.parse(
    readFileSync(join(__dirname, 'jsonb-deep-merge.cases.json'), 'utf8'),
  ) as Array<{ current: unknown; update: unknown; option: string; result: unknown }>;

  it.each(recorded.map((testCase, index) => [index, testCase] as const))(
    'matches recorded case %i',
    (_index, { current, update, option, result }) => {
      expect(jsonbDeepMerge(current, update, option)).toEqual(result);
    },
  );
});
