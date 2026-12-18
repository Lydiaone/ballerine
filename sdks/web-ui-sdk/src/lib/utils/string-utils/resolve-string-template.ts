// Not taken from @ballerine/common: importing that package compiles a JSON schema into code with
// new Function as it loads, which the verification page's Content-Security-Policy forbids.
export const resolveStringTemplate = (str: string, obj?: StringKV) => {
  if (!obj || Object.keys(obj).length === 0) return str;
  return str.replace(/\${(.*?)}/g, (x, g: string) => obj[g]);
};
