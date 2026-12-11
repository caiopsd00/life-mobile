export type PeopleSource = 'contacts' | 'directory';
export type ContactSuggestion = { email: string; name?: string; photo?: string };
type Person = {
  names?: { displayName?: string; metadata?: { primary?: boolean } }[];
  emailAddresses?: { value?: string; metadata?: { primary?: boolean } }[];
  photos?: { url?: string; default?: boolean; metadata?: { primary?: boolean } }[];
};
type SearchResponse = { results?: { person?: Person }[]; people?: Person[] };

export function isGuestEmail(email: string) {
  return /^[^\s@<>,;]+@[^\s@<>,;.]+(?:\.[^\s@<>,;.]+)+$/u.test(email) && email.length <= 254;
}

export const guestEmails = (text: string) => {
  const emails = text.split(/[,;\n]+/).map(email => email.trim()).filter(Boolean);
  const unique = new Map<string, string>();
  for (const email of emails) {
    const key = email.toLowerCase();
    if (!unique.has(key)) unique.set(key, email);
  }
  return [...unique.values()];
};

export function mergeSuggestions(results: ContactSuggestion[]) {
  const contacts = new Map<string, ContactSuggestion>();
  for (const item of results) {
    const id = item.email.toLowerCase();
    const prior = contacts.get(id);
    contacts.set(id, { email: prior?.email ?? item.email, name: prior?.name || item.name, photo: prior?.photo || item.photo });
  }
  return [...contacts.values()];
}

function primary<T extends { metadata?: { primary?: boolean } }>(values: T[] = []) {
  return values.find(value => value.metadata?.primary) ?? values[0];
}

export function isGooglePhoto(url?: string): url is string {
  return typeof url === 'string' && /^https:\/\/([a-z0-9-]+\.)*(googleusercontent\.com|ggpht\.com)\/[^\s]+$/i.test(url);
}

function profilePhoto(person: Person) {
  return primary(person.photos?.filter(photo => !photo.default && isGooglePhoto(photo.url)))?.url;
}

export async function getMyGooglePhoto(token: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const options = {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: controller.signal, redirect: 'error' as const,
    };
    const userInfo = await fetch('https://openidconnect.googleapis.com/v1/userinfo', options);
    if (userInfo.ok) {
      const profile = await userInfo.json() as { picture?: string };
      if (isGooglePhoto(profile?.picture)) return profile.picture;
    }
    const response = await fetch('https://people.googleapis.com/v1/people/me?personFields=photos&sources=READ_SOURCE_TYPE_PROFILE', options);
    if (!response.ok) throw new Error(response.status === 403
      ? 'O Google recusou o acesso à foto. Confira se a People API está habilitada e se a conta tem acesso.'
      : 'Não foi possível consultar a foto da conta Google.');
    return profilePhoto(await response.json() as Person);
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError) {
      throw new Error('Não foi possível conectar ao Google para buscar a foto. Confira a internet e tente novamente.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function contactSuggestions(payload: SearchResponse) {
  const people = payload.people ?? payload.results?.flatMap(result => result.person ? [result.person] : []) ?? [];
  return mergeSuggestions(people.flatMap(person => {
    const name = primary(person.names)?.displayName;
    const photo = profilePhoto(person);
    return (person.emailAddresses ?? []).flatMap(item =>
      item.value && isGuestEmail(item.value) ? [{ email: item.value, name, photo }] : []);
  }));
}

async function queryPeople(token: string, source: PeopleSource, query: string, signal?: AbortSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  if (signal?.aborted) abort();
  const params = new URLSearchParams({ query, readMask: 'names,emailAddresses,photos', pageSize: '12' });
  const method = source === 'contacts' ? 'searchContacts' : 'searchDirectoryPeople';
  if (source === 'directory') {
    params.append('sources', 'DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE');
    params.append('sources', 'DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT');
  }
  try {
    const response = await fetch(`https://people.googleapis.com/v1/people:${method}?${params}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(response.status === 403
      ? 'O Google recusou a consulta. Confira a People API e as permissões da conta.'
      : 'Não foi possível consultar os contatos do Google.');
    return contactSuggestions(await response.json() as SearchResponse);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export const warmGoogleContacts = (token: string) => queryPeople(token, 'contacts', '');
export const queryGooglePeople = queryPeople;

export function matchGuestSuggestions(contacts: ContactSuggestion[], text: string) {
  const query = text.trim().toLowerCase();
  if (query.length < 2) return [];
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const terms = normalize(query).split(/\s+/);
  return contacts.map(person => {
    const email = person.email.toLowerCase();
    const searchable = normalize(`${person.name ?? ''} ${email}`);
    const score = email === query ? 3 : email.startsWith(query) ? 2 :
      terms.every(term => searchable.includes(term)) ? 1 : 0;
    return { person, score };
  }).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || Number(!!b.person.photo) - Number(!!a.person.photo))
    .map(item => item.person);
}

export function rememberGuests(guests: string, saved: ContactSuggestion[] = [], fresh: ContactSuggestion[] = []) {
  const emails = new Set(guestEmails(guests).map(email => email.toLowerCase()));
  const contacts = mergeSuggestions([...fresh, ...saved].map(person =>
    ({ ...person, photo: isGooglePhoto(person.photo) ? person.photo : undefined })))
    .filter(person => emails.has(person.email.toLowerCase()) && (person.name || person.photo));
  return contacts.length ? contacts : undefined;
}
