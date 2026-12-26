import { runOn } from '../core/device';
import { alarms } from '../src/phone/alarms';
import { phone } from './phone/told';

const onlyOnPhone = async () => { throw new Error('Por enquanto, só pelo celular.'); };

/** What the page gives the Life's rules. The database and Google are the server's: the page only asks it. */
runOn({
  place: 'computer',
  newId: () => crypto.randomUUID(),
  fetch: (url, init) => fetch(url, init),
  choices: {
    // A choice made on this computer stays in this browser and never reaches the phone; what was not chosen here follows it.
    read: async key => localStorage.getItem(key) ?? phone.now?.preferences[key] ?? null,
    save: async (key, value) => localStorage.setItem(key, value),
    forget: async key => localStorage.removeItem(key),
  },
  openDatabase: onlyOnPhone,
  google: null,
  alarms,
  readAttachment: onlyOnPhone,
});
