import { writable } from 'svelte/store';
import { Languages } from './types';
import { texts } from '../../services/configuration-manager';

export const currentLanguage = writable<Languages>('en');

let language: string;

currentLanguage.subscribe(lang => {
  language = lang;
});

const FALLBACK_LANGUAGE = 'en';

const translate = (lang: string, namespace: string, key: string) => {
  let path = `${lang}.${namespace}.${key}`;

  let text = get(texts, path);
  if (!text) {
    const namespacePath = namespace.split('.');
    const lastKey = namespacePath.pop();
    path = `${lang}.${namespacePath.join('.')}.${key}`;
    text = get(texts, path);
    console.log('fallback to default translation, missing key', lastKey);
  }

  return { text, path };
};

export const t = (namespace: string, key: string) => {
  const { text, path } = translate(language, namespace, key);

  // A language that is unknown or incomplete falls back to English instead of an error text.
  return (
    text || translate(FALLBACK_LANGUAGE, namespace, key).text || 'Missing translation: ' + path
  );
};

const get = (obj: Record<string, unknown>, path: string): string => {
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  const result = path.split('.').reduce((res, key) => res && res[key], obj);
  return result;
};
