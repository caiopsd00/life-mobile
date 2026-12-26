import { device } from '../device';
import { type ContactSuggestion, mergeSuggestions } from '../model/guests';
import * as db from '../storage';
import { authorize, type Credential, peopleCredential, queue } from './access';
import { type PeopleSource, queryGooglePeople, warmGoogleContacts } from './people';

/** The search for guests in the contacts and in the directory of each account, with what was already found kept for five minutes. */

type PeopleSession = { credential: Credential; expires: number; warm?: Promise<unknown>; results: Map<string, ContactSuggestion[]> };
const peopleSessions = new Map<string, Promise<PeopleSession>>();
const newSession = (credential: Credential): PeopleSession => ({ credential, expires: Date.now() + 300_000, results: new Map() });

/** Drops what was kept of a disconnected account. */
export function forgetPeople(email: string) {
  for (const source of ['contacts', 'directory'] satisfies PeopleSource[]) peopleSessions.delete(`${email}:${source}`);
}

export function setGooglePeopleAccess(email: string, source: PeopleSource, enabled: boolean) {
  return queue(async () => {
    if (enabled) {
      const credential = await authorize(google => google.authorizePeople(email, source, true));
      if (!credential) return null;
      if (credential.email !== email) throw new Error('Selecione a conta Google da agenda.');
      peopleSessions.set(`${email}:${source}`, Promise.resolve(newSession(credential)));
    } else {
      peopleSessions.delete(`${email}:${source}`);
    }
    await db.setGooglePeoplePermission(email, source, enabled);
    return { changed: true, accounts: (await db.listGoogleAccounts()).length, problems: 0 };
  });
}

async function peopleSession(email: string, source: PeopleSource): Promise<PeopleSession> {
  const key = `${email}:${source}`;
  const existing = peopleSessions.get(key);
  if (existing) {
    const session = await existing;
    if (session.expires > Date.now()) return session;
    if (peopleSessions.get(key) !== existing) return peopleSession(email, source);
  }
  const request = peopleCredential(email, source).then(credential => newSession(credential));
  peopleSessions.set(key, request);
  try { return await request; }
  catch (error) {
    if (peopleSessions.get(key) === request) peopleSessions.delete(key);
    throw error;
  }
}

export async function searchGooglePeople(email: string, text: string, signal?: AbortSignal) {
  const query = text.trim().slice(0, 254);
  if (!device.google || query.length < 2 || signal?.aborted) return [];
  const account = (await db.listGoogleAccounts()).find(account => account.email === email);
  const sources: PeopleSource[] = [];
  if (account?.contactsEnabled) sources.push('contacts');
  if (account?.directoryEnabled) sources.push('directory');
  if (!sources.length) throw new Error('Ative a busca de contatos desta conta em Agendas → Google Agenda.');
  const results = await Promise.allSettled(sources.map(async source => {
    const session = await peopleSession(email, source);
    if (signal?.aborted) return [];
    const cached = session.results.get(query);
    if (cached) return cached;
    if (source === 'contacts') {
      session.warm ??= warmGoogleContacts(session.credential.accessToken).catch(error => {
        session.warm = undefined;
        throw error;
      });
      await session.warm;
    }
    if (signal?.aborted) return [];
    const found = await queryGooglePeople(session.credential.accessToken, source, query, signal);
    if (session.results.size >= 80) session.results.clear();
    session.results.set(query, found);
    return found;
  }));
  if (signal?.aborted) return [];
  const available = results.filter(result => result.status === 'fulfilled');
  if (!available.length) {
    const failed = results[0];
    throw failed.status === 'rejected' ? failed.reason : new Error('Não foi possível acessar os contatos.');
  }
  return mergeSuggestions(available.flatMap(result => result.value));
}

/** The people with exactly these e-mails, looked up four at a time; the ones Google does not find are left out. */
export async function findGooglePeople(account: string, emails: string[], signal: AbortSignal) {
  const found: ContactSuggestion[] = [];
  for (let index = 0; index < emails.length && !signal.aborted; index += 4) {
    const group = await Promise.allSettled(emails.slice(index, index + 4).map(async email =>
      (await searchGooglePeople(account, email, signal)).find(person => person.email.toLowerCase() === email.toLowerCase())));
    for (const result of group) if (result.status === 'fulfilled' && result.value) found.push(result.value);
  }
  return found;
}
