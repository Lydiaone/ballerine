import { writable } from 'svelte/store';

import { IAppConfiguration } from './types';
import { configuration as defaultConfiguration } from '../../configuration/configuration';

export const configuration = writable<IAppConfiguration>(defaultConfiguration);

// A debugging aid for development only: it prints the configuration, which holds the end user's
// token.
if (import.meta.env.DEV) {
  Object.defineProperty(window, 'configStore', {
    // Configurable, so loading this module again (hot reload) can define it again.
    configurable: true,
    get: () => configuration.subscribe(e => console.log(e)),
  });
}
