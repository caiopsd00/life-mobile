import type { GoogleEvent } from '../core/googleCalendar/types.ts';

/** The agenda the server makes to try writing in. Its authorization reaches only agendas made with it, and here only this one. */
export const testAgendaName = 'Life · Teste';
const root = 'https://www.googleapis.com/calendar/v3';
const agendaPath = (id: string) => `/calendars/${encodeURIComponent(id)}`;

/** Lets the Life's own code work in one agenda: what is about anything else, or would invite or e-mail someone, stops here. */
export const onlyInAgenda = (fetcher: typeof fetch, id: string): typeof fetch => async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const path = url.href.startsWith(`${root}/`) ? url.pathname.slice(new URL(root).pathname.length) : '';
  if (method === 'GET' && path === '/users/me/calendarList') {
    // Google refuses the list to this authorization, even for the agenda made with it and whatever its documentation says. It does
    // tell about the agenda by itself, which belongs to the account that made it.
    const response = await fetcher(`${root}${agendaPath(id)}`, init);
    return response.ok ? Response.json({ items: [{ ...await response.json() as object, accessRole: 'owner' }] }) : response;
  }
  const events = `${agendaPath(id)}/events`;
  const inside = path === events || path.startsWith(`${events}/`) && !path.endsWith('/move');
  if (!inside && !(method === 'GET' && path === '/colors')) throw new Error('Neste teste o servidor só mexe na agenda de teste.');
  if (method !== 'GET' && (url.searchParams.get('sendUpdates') !== 'none' || /"attendees"/.test(String(init?.body ?? '')))) throw new Error('Neste teste ninguém é convidado nem avisado.');
  return fetcher(input, init);
};

/** What is asked of Google without the Life in between: the agenda itself, and what there is in it, for the Life to be compared with. */
export function testAgenda(accessToken: string, fetcher: typeof fetch = fetch) {
  async function call<T>(method: string, path: string, body?: object, gone?: T): Promise<T> {
    const response = await fetcher(`${root}${path}`, { method, headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(30_000), ...(body ? { body: JSON.stringify(body) } : {}) });
    if (gone !== undefined && (response.status === 404 || response.status === 410)) return gone;
    if (!response.ok) throw new Error(`O Google respondeu ${response.status} na agenda de teste.`);
    return (response.status === 204 ? undefined : await response.json()) as T;
  }
  const events = (id: string) => `${agendaPath(id)}/events`;
  /** Every page of a list of events. */
  async function list(id: string, parameters: Record<string, string>) {
    const items: GoogleEvent[] = [];
    for (let page: string | undefined = ''; page !== undefined;) {
      const answer: { items?: GoogleEvent[]; nextPageToken?: string } = await call('GET', `${events(id)}?${new URLSearchParams({ maxResults: '2500', ...parameters, ...(page ? { pageToken: page } : {}) })}`);
      items.push(...answer.items ?? []);
      page = answer.nextPageToken;
    }
    return items;
  }
  return {
    create: async () => (await call<{ id: string }>('POST', '/calendars', { summary: testAgendaName, timeZone: 'America/Sao_Paulo',
      description: 'Agenda criada pelo servidor do Life só para testar a escrita. Pode apagar quando o teste terminar.' })).id,
    exists: async (id: string) => !!await call<object | null>('GET', agendaPath(id), undefined, null),
    remove: (id: string) => call<object | undefined>('DELETE', agendaPath(id), undefined, {}),
    /** The events as they are kept, a series as one. */
    kept: (id: string) => list(id, { singleEvents: 'false' }),
    /** The events as Google Agenda shows them, each day of a series on its own. */
    shown: (id: string, from: string, to: string) => list(id, { singleEvents: 'true', orderBy: 'startTime', timeMin: from, timeMax: to }),
    put: (id: string, event: Partial<GoogleEvent>) => call<GoogleEvent>('POST', `${events(id)}?sendUpdates=none`, event),
    change: (id: string, event: string, body: object) => call<GoogleEvent>('PATCH', `${events(id)}/${encodeURIComponent(event)}?sendUpdates=none`, body),
    drop: (id: string, event: string) => call<object | undefined>('DELETE', `${events(id)}/${encodeURIComponent(event)}?sendUpdates=none`, undefined, {}),
  };
}
export type TestAgenda = ReturnType<typeof testAgenda>;
