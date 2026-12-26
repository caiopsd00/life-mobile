import { runOn } from '../core/device';
import { alarms } from '../src/phone/alarms';
import { encodeAttachment } from './attachments';
import { askThrough, isOpenRouter, keepKey, keyKind, readMark } from './openRouter';
import { phone } from './phone/told';

/** The same while this page is open, also after it is loaded again. */
const tab = sessionStorage.getItem('life.pagina') ?? crypto.randomUUID();
sessionStorage.setItem('life.pagina', tab);

const onlyOnPhone = async () => { throw new Error('Por enquanto, só pelo celular.'); };

/** What the page gives the Life's rules. The database and Google are the server's: the page only asks it. */
runOn({
  place: 'computer',
  tab,
  newId: () => crypto.randomUUID(),
  fetch: (url, init) => isOpenRouter(url) ? askThrough(url, init) : fetch(url, init),
  choices: {
    // A choice made on this computer stays in this browser and never reaches the phone; what was not chosen here follows it.
    // The keys of OpenRouter never stay in the browser: they are the server's.
    read: async key => { const kind = keyKind(key); return kind ? readMark(kind) : localStorage.getItem(key) ?? phone.now?.preferences[key] ?? null; },
    save: async (key, value) => { const kind = keyKind(key); return kind ? keepKey(kind, value) : localStorage.setItem(key, value); },
    forget: async key => { const kind = keyKind(key); return kind ? keepKey(kind, null) : localStorage.removeItem(key); },
  },
  openDatabase: onlyOnPhone,
  google: null,
  alarms,
  readAttachment: encodeAttachment,
});
