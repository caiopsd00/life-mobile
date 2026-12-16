import { isGooglePhoto, isGuestEmail, mergeSuggestions } from '../model/guests';
import { callGoogle } from './http';

/** Google's People API: the contacts and the directory of an account, and its own photo. */

export type PeopleSource = 'contacts' | 'directory';
type Person = {
  names?: { displayName?: string; metadata?: { primary?: boolean } }[];
  emailAddresses?: { value?: string; metadata?: { primary?: boolean } }[];
  photos?: { url?: string; default?: boolean; metadata?: { primary?: boolean } }[];
};
type SearchResponse = { results?: { person?: Person }[]; people?: Person[] };

function primary<T extends { metadata?: { primary?: boolean } }>(values: T[] = []) {
  return values.find(value => value.metadata?.primary) ?? values[0];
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

/** An empty query warms up Google's contact search, as its API asks before the first one. */
export const warmGoogleContacts = (token: string) => queryGooglePeople(token, 'contacts', '');

export async function queryGooglePeople(token: string, source: PeopleSource, query: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ query, readMask: 'names,emailAddresses,photos', pageSize: '12' });
  const method = source === 'contacts' ? 'searchContacts' : 'searchDirectoryPeople';
  if (source === 'directory') {
    params.append('sources', 'DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE');
    params.append('sources', 'DIRECTORY_SOURCE_TYPE_DOMAIN_CONTACT');
  }
  return callGoogle(token, `https://people.googleapis.com/v1/people:${method}?${params}`, async response => {
    if (!response.ok) throw new Error(response.status === 403
      ? 'O Google recusou a consulta. Confira a People API e as permissões da conta.'
      : 'Não foi possível consultar os contatos do Google.');
    return contactSuggestions(await response.json() as SearchResponse);
  }, { timeout: 8_000, signal });
}
