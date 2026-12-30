import type { GoogleEvent } from '../core/googleCalendar/types.ts';

/** The agendas the server makes to try writing in: the second one is for what goes from one to the other. Its authorization reaches only agendas made with it, and here only these. */
export const testAgendaNames = ['Life · Teste', 'Life · Teste 2'];
/** Who is invited in the test. The domain belongs to nobody, and is kept for this: no message to it reaches anyone. */
export const testGuests = ['ana@example.com', 'bruno@example.com', 'carla@example.com'];
const root = 'https://www.googleapis.com/calendar/v3';
const agendaPath = (id: string) => `/calendars/${encodeURIComponent(id)}`;

/** If the body of a request invites somebody who is not made up. The agenda itself is among the guests of what is in it. */
function invites(body: unknown, agendas: string[]) {
  if (!/"attendees"/.test(String(body ?? ''))) return false;
  const { attendees } = JSON.parse(String(body)) as { attendees?: { email?: string }[] };
  return !attendees || attendees.some(({ email }) => !email || ![...testGuests, ...agendas].includes(email));
}

/** Lets the Life's own code work in these agendas: what is about anything else, or would invite a real person or e-mail someone, stops here. */
export const onlyInAgendas = (fetcher: typeof fetch, agendas: string[]): typeof fetch => async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const path = url.href.startsWith(`${root}/`) ? url.pathname.slice(new URL(root).pathname.length) : '';
  if (method === 'GET' && path === '/users/me/calendarList') {
    // Google refuses the list to this authorization, even for the agenda made with it and whatever its documentation says. It does
    // tell about each agenda by itself, which belongs to the account that made it.
    const responses = await Promise.all(agendas.map(id => fetcher(`${root}${agendaPath(id)}`, init)));
    return responses.find(({ ok }) => !ok) ?? Response.json({ items: await Promise.all(responses.map(async response => ({ ...await response.json() as object, accessRole: 'owner' }))) });
  }
  const inside = agendas.some(id => { const events = `${agendaPath(id)}/events`; return path === events || path.startsWith(`${events}/`); })
    && (!path.endsWith('/move') || agendas.includes(url.searchParams.get('destination') ?? ''));
  if (!inside && !(method === 'GET' && path === '/colors')) throw new Error('Neste teste o servidor só mexe nas agendas de teste.');
  if (method !== 'GET' && (url.searchParams.get('sendUpdates') !== 'none' || invites(init?.body, agendas))) throw new Error('Neste teste ninguém de verdade é convidado nem avisado.');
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
    create: async (name: string) => (await call<{ id: string }>('POST', '/calendars', { summary: name, timeZone: 'America/Sao_Paulo',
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
