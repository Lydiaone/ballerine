// The JSON merge that the database function jsonb_deep_merge_with_options (a plv8 function, see
// prisma/migrations/20231122094527_fix_jsonb_deep_merge_with_options_primitives_bug) did, now run
// in the backend: managed PostgreSQL such as DigitalOcean's does not offer plv8.
//
// The body below is the function's JavaScript as it was, so stored data merges exactly as before,
// quirks included (for example, a string merged into an object spreads into its characters). Do
// not tidy it up: jsonb-deep-merge.unit.test.ts holds results taken from the database function.
// The workflow engine's deepMergeWithOptions (@ballerine/workflow-core) is a different merge.

export type JsonbArrayMergeOption = 'by_id' | 'by_index' | 'concat' | 'replace';

/* eslint-disable @typescript-eslint/no-explicit-any, prefer-const -- the function's own code, kept as it was */
const mergeObjects = (obj1: any, obj2: any) => {
  const result = { ...obj1 };

  for (let key in obj2) {
    if (typeof obj2[key] === 'object' && obj2[key] !== null && !Array.isArray(obj2[key]) && key in result) {
      result[key] = mergeObjects(result[key], obj2[key]);
    } else {
      result[key] = obj2[key];
    }
  }

  return result;
};

const mergeArraysById = (arr1: any, arr2: any) => {
  const combined = [...arr1, ...arr2];
  const ids = Array.from(new Set(combined.map(item => item.id)));
  return ids.map(id => {
    const sameIdItems = combined.filter(item => item.id === id);
    return sameIdItems.reduce(mergeObjects, {});
  });
};

const mergeArraysByIndex = (arr1: any, arr2: any) => {
  const maxLength = Math.max(arr1.length, arr2.length);
  const result = new Array(maxLength);

  for (let i = 0; i < maxLength; i++) {
    if (i < arr1.length && i < arr2.length) {
      if (typeof arr1[i] !== 'object' && typeof arr2[i] !== 'object') {
        result[i] = arr2[i];
      } else {
        result[i] = mergeObjects(arr1[i], arr2[i]);
      }
    } else {
      result[i] = arr1[i] || arr2[i];
    }
  }

  return result;
};

const deepMergeWithOptions = (val1: any, val2: any, array_merge_option = 'concat'): any => {
  // Handle array inputs
  if (Array.isArray(val1) && Array.isArray(val2)) {
    if (array_merge_option === 'replace') {
      return val2;
    } else {
      switch (array_merge_option) {
        case 'by_id': {
          // Merge by_id could not be performed on primite or falsy (null, undefined) values.
          // Checking of some of value within array doesnt include id or falsy and forcing merge by_index strategy
          if (val1.some((val: any) => !Boolean(val?.id)) || val2.some((val: any) => !Boolean(val?.id))) {
            return mergeArraysByIndex(val1, val2);
          }
          return mergeArraysById(val1, val2);
        }
        case 'by_index':
          return mergeArraysByIndex(val1, val2);
        case 'concat':
        default:
          return [...val1, ...val2];
      }
    }
  }
  // Handle object inputs
  else if (typeof val1 === 'object' && val1 !== null && typeof val2 === 'object' && val2 !== null) {
    const result = { ...val1 };

    for (let key in val2) {
      if (Array.isArray(val2[key])) {
        if (array_merge_option === 'replace') {
          result[key] = val2[key];
        } else {
          switch (array_merge_option) {
            case 'by_id': {
              // Merging arrays of primitives using by_index strategy
              if (val1[key]?.some((val: any) => !Boolean(val?.id)) || val2[key]?.some((val: any) => !Boolean(val?.id))) {
                result[key] = mergeArraysByIndex(val1[key], val2[key]);
                break;
              }
              result[key] = mergeArraysById(val1[key] || [], val2[key]);
              break;
            }
            case 'by_index':
              result[key] = mergeArraysByIndex(val1[key] || [], val2[key]);
              break;
            case 'concat':
            default:
              result[key] = [...(val1[key] || []), ...val2[key]];
          }
        }
      } else if (typeof val2[key] === 'object' && val2[key] !== null && !Array.isArray(val2[key]) && key in result) {
        result[key] = deepMergeWithOptions(result[key], val2[key], array_merge_option);
      } else {
        result[key] = val2[key];
      }
    }

    return result;
  }
  // For all other types of inputs, return the second value
  else {
    return val2;
  }
};

/* eslint-enable @typescript-eslint/no-explicit-any, prefer-const */

/**
 * Merges `update` into `current` as jsonb_deep_merge_with_options did. Both are JSON values (as
 * read from a jsonb column or parsed from JSON); the result is a fresh JSON value that shares no
 * objects with either. Throws where the database function raised an error.
 */
export const jsonbDeepMerge = (
  current: unknown,
  update: unknown,
  // A JsonbArrayMergeOption; any other value merges as 'concat', as the database function did.
  arrayMergeOption: string = 'concat',
): unknown => {
  // Copies first, so the merge cannot change the caller's values. The database function worked on
  // copies too.
  const merged = deepMergeWithOptions(fromJsonb(current), fromJsonb(update), arrayMergeOption);

  return toJsonb(merged);
};

// plv8 turned the function's result into jsonb leaving out undefined values: array entries holding
// undefined were dropped (not turned into null) and so were object keys holding undefined.
const toJsonb = (value: any): unknown => {
  if (Array.isArray(value)) {
    return value.filter(entry => entry !== undefined).map(toJsonb);
  }

  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, toJsonb(entry)]),
    );
  }

  return value;
};

const toJson = (value: unknown) => JSON.parse(JSON.stringify(value));

// plv8 handed a jsonb value that is not an object or array (a string, number, boolean or null) to
// the function inside a one-item array, the way PostgreSQL stores such values.
const fromJsonb = (value: unknown) => {
  const copy = toJson(value);

  return copy !== null && typeof copy === 'object' ? copy : [copy];
};
