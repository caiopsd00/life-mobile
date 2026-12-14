import type { GoogleCreateBody } from './create';
import type { GooglePushJob } from './update';

export type GoogleDate = { date?: string; dateTime?: string; timeZone?: string };
export type GoogleReminder = { method?: string; minutes?: number };
export type GoogleAttendee = {
  email?: string; displayName?: string; organizer?: boolean; self?: boolean; optional?: boolean; resource?: boolean; responseStatus?: string; comment?: string;
};
export type GoogleAttachment = { fileUrl?: string; title?: string; mimeType?: string };
export type GooglePerson = { email?: string; displayName?: string; self?: boolean };
export type ConferenceData = {
  createRequest?: { requestId?: string; conferenceSolutionKey?: { type: string }; status?: { statusCode?: string } };
  conferenceSolution?: { key?: { type?: string } };
  entryPoints?: { entryPointType?: string; uri?: string; label?: string }[];
};
export type GoogleEvent = {
  id: string; etag?: string; iCalUID?: string; status?: string; recurringEventId?: string; originalStartTime?: GoogleDate;
  summary?: string; description?: string; location?: string; start?: GoogleDate; end?: GoogleDate;
  recurrence?: string[]; visibility?: string; transparency?: string; eventType?: string;
  outOfOfficeProperties?: { autoDeclineMode?: string };
  conferenceData?: ConferenceData;
  htmlLink?: string; colorId?: string; organizer?: GooglePerson; creator?: GooglePerson;
  reminders?: { useDefault?: boolean; overrides?: GoogleReminder[] };
  attendees?: GoogleAttendee[]; attendeesOmitted?: boolean; hangoutLink?: string; attachments?: GoogleAttachment[];
  guestsCanModify?: boolean; guestsCanInviteOthers?: boolean; guestsCanSeeOtherGuests?: boolean;
  /** A copy whose title, description, place, date, time and repetition no one can change. */
  locked?: boolean;
  extendedProperties?: { private?: { lifeCreation?: string; vidaCreation?: string } };
};
export type GoogleCalendar = {
  id: string; summary?: string; summaryOverride?: string; timeZone?: string; accessRole?: string; backgroundColor?: string; primary?: boolean;
  defaultReminders?: GoogleReminder[];
  conferenceProperties?: { allowedConferenceSolutionTypes?: string[] };
};
type Page<T> = { items?: T[]; nextPageToken?: string; nextSyncToken?: string };

const apiRoot = 'https://www.googleapis.com/calendar/v3';
const calendarFields = 'nextPageToken,items(id,summary,summaryOverride,timeZone,accessRole,backgroundColor,primary,defaultReminders(method,minutes),conferenceProperties(allowedConferenceSolutionTypes))';
const eventProperties = 'id,etag,iCalUID,status,recurringEventId,originalStartTime,summary,description,location,start,end,recurrence,visibility,transparency,eventType,outOfOfficeProperties(autoDeclineMode),htmlLink,colorId,organizer(email,displayName,self),creator(email,displayName),reminders(useDefault,overrides(method,minutes)),attendees(email,displayName,organizer,self,optional,resource,responseStatus,comment),attendeesOmitted,guestsCanModify,locked,guestsCanInviteOthers,guestsCanSeeOtherGuests,hangoutLink,conferenceData(createRequest(status),conferenceSolution(key),entryPoints(entryPointType,uri,label)),attachments(fileUrl,title,mimeType),extendedProperties(private)';
const eventFields = `nextPageToken,nextSyncToken,items(${eventProperties})`;

const limitReasons = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded']);

export class GoogleCalendarHttpError extends Error {
  /** The Google answers some usage limits with 403; those are a pause, not a missing permission. */
  readonly limited: boolean;
  constructor(readonly status: number, reason?: string) {
    const limited = status === 429 || status === 403 && !!reason && limitReasons.has(reason);
    super(status === 401 ? 'Autorize novamente esta conta do Google no Life.' :
      limited ? 'O Google limitou as consultas temporariamente. Tente mais tarde.' :
        status === 403 ? 'O Google recusou a leitura da agenda. Confira as permissões e a configuração da API.' :
          'O Google Agenda não respondeu à atualização. Tente novamente.');
    this.limited = limited;
  }
}

async function httpError(response: Response) {
  if (response.status !== 403) return new GoogleCalendarHttpError(response.status);
  const body = await response.json().catch(() => undefined) as { error?: { errors?: { reason?: string }[] } } | undefined;
  return new GoogleCalendarHttpError(response.status, body?.error?.errors?.[0]?.reason);
}

async function list<T>(token: string, path: string, parameters: Record<string, string>, completeSync = false) {
  const items: T[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const query = new URLSearchParams(parameters);
    if (pageToken) query.set('pageToken', pageToken);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    let page: Page<T>;
    try {
      const response = await fetch(`${apiRoot}${path}?${query}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: controller.signal,
      });
      if (!response.ok) throw await httpError(response);
      page = await response.json() as Page<T>;
      if (!page || typeof page !== 'object' || (page.items && !Array.isArray(page.items))) throw new Error();
    } catch (error) {
      if (error instanceof GoogleCalendarHttpError) throw error;
      throw new Error('Não foi possível ler o Google Agenda. Confira a internet e tente novamente.');
    } finally { clearTimeout(timeout); }
    for (const item of page.items ?? []) items.push(item);
    pageToken = page.nextPageToken;
    if (!pageToken) {
      if (completeSync && !page.nextSyncToken) throw new Error('O Google Agenda não concluiu a atualização. Tente novamente.');
      return { items, nextSyncToken: page.nextSyncToken ?? '' };
    }
    if (seen.has(pageToken)) throw new Error('O Google Agenda repetiu uma página durante a atualização.');
    seen.add(pageToken);
  } while (pageToken);
  throw new Error('O Google Agenda não retornou todos os eventos.');
}

export const calendarAccessRank = (role?: string) => {
  switch (role) {
    case 'owner': return 4;
    case 'writer': return 3;
    case 'writerWithoutPrivateAccess': return 2;
    case 'reader': return 1;
    default: return 0;
  }
};
export const calendarCanEdit = (rank: number) => rank >= 2;

export const listGoogleCalendars = (token: string) => list<GoogleCalendar>(token, '/users/me/calendarList', {
  showHidden: 'true', maxResults: '250', fields: calendarFields,
});

export async function listGoogleChanges(token: string, calendarId: string, previousToken?: string | null) {
  const path = `/calendars/${encodeURIComponent(calendarId)}/events`;
  const parameters = { singleEvents: 'false', showDeleted: 'true', maxResults: '2500', fields: eventFields };
  if (previousToken) {
    try {
      return { ...await list<GoogleEvent>(token, path, { ...parameters, syncToken: previousToken }, true), full: false };
    } catch (error) {
      if (!(error instanceof GoogleCalendarHttpError) || error.status !== 410) throw error;
    }
  }
  return { ...await list<GoogleEvent>(token, path, parameters, true), full: true };
}

export const allowsGoogleMeet = (calendar: GoogleCalendar) =>
  calendar.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') === true;

export const googleMeetRequest = (requestId: string): ConferenceData => ({
  createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } },
});

export const googleVideoLink = (event: GoogleEvent) =>
  event.hangoutLink || event.conferenceData?.entryPoints?.find(point => point.entryPointType === 'video')?.uri;

export function googleMeetStatus(event: GoogleEvent): 'pending' | 'failure' | undefined {
  if (googleVideoLink(event)) return;
  const request = event.conferenceData?.createRequest;
  if (request) return request.status?.statusCode === 'failure' ? 'failure' : 'pending';
}

type EventWrite = { method: 'POST' | 'PATCH'; body: GoogleCreateBody | { conferenceData: ConferenceData } | GooglePushJob['body'] | Record<string, never>;
  etag?: string; notify?: boolean; query?: Record<string, string> };
async function requestGoogleEvent(token: string, path: string, write?: EventWrite) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const { quietGuests, ...body } = (write?.body ?? {}) as GoogleCreateBody;
    const query = new URLSearchParams({ fields: eventProperties });
    if (write && body.eventType !== 'outOfOffice') {
      query.set('sendUpdates', write.notify || write.method === 'POST' && body.attendees?.length && !quietGuests ? 'all' : 'none');
    }
    // Sending conferenceData, even null to remove the call, needs the conference version.
    if (body.conferenceData !== undefined) query.set('conferenceDataVersion', '1');
    for (const [key, value] of Object.entries(write?.query ?? {})) query.set(key, value);
    if (body.attachments?.length) query.set('supportsAttachments', 'true');
    const response = await fetch(`${apiRoot}${path}?${query}`, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(write ? { 'Content-Type': 'application/json' } : {}),
        ...(write?.etag ? { 'If-Match': write.etag } : {}),
      },
      ...(write ? { body: JSON.stringify(body) } : {}), signal: controller.signal,
    });
    if (!response.ok) throw await httpError(response);
    const event = await response.json() as GoogleEvent;
    if (!event?.id) throw new Error();
    return event;
  } catch (error) {
    if (error instanceof GoogleCalendarHttpError) throw error;
    throw new Error('Não foi possível confirmar a resposta do Google Agenda. Confira a internet.');
  } finally { clearTimeout(timeout); }
}

export async function createGoogleEvent(token: string, calendarId: string, body: GoogleCreateBody) {
  const path = `/calendars/${encodeURIComponent(calendarId)}/events`;
  try {
    return await requestGoogleEvent(token, path, { method: 'POST', body });
  } catch (error) {
    if (!(error instanceof GoogleCalendarHttpError) || error.status !== 409) throw error;
    // A previous attempt can have reached Google even if its response did not reach the phone.
    return requestGoogleEvent(token, `${path}/${encodeURIComponent(body.id)}`);
  }
}

export async function addGoogleMeetConference(token: string, calendarId: string, eventId: string, requestId: string) {
  const path = `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const event = await requestGoogleEvent(token, path);
  if (event.id !== eventId || event.status === 'cancelled' || (event.eventType && event.eventType !== 'default')) {
    throw new Error('Este evento não está disponível para adicionar um Google Meet.');
  }
  if (googleVideoLink(event) || googleMeetStatus(event) === 'pending') return event;
  if (event.conferenceData?.conferenceSolution || event.conferenceData?.entryPoints?.length) {
    throw new Error('Este evento já tem uma conferência configurada no Google Agenda.');
  }
  if (!event.etag) throw new Error('O Google não confirmou a versão deste evento. Tente sincronizá-lo novamente.');
  const updated = await requestGoogleEvent(token, path, {
    method: 'PATCH', etag: event.etag, body: { conferenceData: googleMeetRequest(requestId) },
  });
  if (updated.id !== eventId || (!googleVideoLink(updated) && !googleMeetStatus(updated))) {
    throw new Error('O Google ainda não confirmou a criação do link. Sincronize e confira o evento.');
  }
  return updated;
}

/**
 * Writes the reminders or the color the user changed in the Life. A patch touches only those fields, so a change
 * made meanwhile to anything else of the event in Google is kept; nobody is notified.
 */
export async function patchGoogleEvent(token: string, calendarId: string, eventId: string, body: GooglePushJob['body'], notify = false) {
  return withOccurrenceLookup(token, calendarId, eventId, async id => {
    const event = await requestGoogleEvent(token, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`, { method: 'PATCH', body, notify });
    if (event.id !== id) throw new Error('O Google Agenda retornou outro evento para esta alteração.');
    return event;
  });
}

/** Moves an event, or a whole series, to another agenda, as Google Agenda's agenda field does. Returns it as the new agenda has it. */
export async function moveGoogleEvent(token: string, calendarId: string, eventId: string, destination: string, notify = false) {
  return requestGoogleEvent(token, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}/move`,
    { method: 'POST', body: {}, notify, query: { destination } });
}

/** Deletes an event, or one occurrence of a series, in Google, e-mailing the guests only if asked. One already gone counts as deleted. */
export async function deleteGoogleEvent(token: string, calendarId: string, eventId: string, notify = false) {
  await withOccurrenceLookup(token, calendarId, eventId, async id => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const response = await fetch(`${apiRoot}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}?sendUpdates=${notify ? 'all' : 'none'}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
      });
      if (!response.ok && response.status !== 410) throw await httpError(response);
    } catch (error) {
      if (error instanceof GoogleCalendarHttpError) throw error;
      throw new Error('Não foi possível falar com o Google Agenda. Confira a internet e tente de novo.');
    } finally { clearTimeout(timeout); }
  });
}

async function withOccurrenceLookup<T>(token: string, calendarId: string, eventId: string, run: (id: string) => Promise<T>) {
  const events = `/calendars/${encodeURIComponent(calendarId)}/events`;
  try {
    return await run(eventId);
  } catch (error) {
    // An occurrence of a series is addressed by the series and its original start. If Google names it otherwise,
    // the Life finds it among the series' occurrences by that start.
    const instance = /^(.+)_(\d{8})(T\d{6}Z)?$/.exec(eventId);
    if (!(error instanceof GoogleCalendarHttpError) || error.status !== 404 || !instance) throw error;
    const [, seriesId, day, time] = instance;
    const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
    const originalStart = time ? `${date}T${time.slice(1, 3)}:${time.slice(3, 5)}:${time.slice(5, 7)}Z` : date;
    const found = await findGoogleInstance(token, `${events}/${encodeURIComponent(seriesId)}/instances`, originalStart);
    if (!found || found === eventId) throw error;
    return run(found);
  }
}

async function findGoogleInstance(token: string, path: string, originalStart: string) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const query = new URLSearchParams({ originalStart, showDeleted: 'false', fields: 'items(id)' });
    const response = await fetch(`${apiRoot}${path}?${query}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) return undefined;
    const answer = await response.json() as { items?: { id?: string }[] };
    return answer.items?.length === 1 ? answer.items[0].id : undefined;
  } catch {
    return undefined;
  } finally { clearTimeout(timeout); }
}

export async function listGoogleEventColors(token: string): Promise<Record<string, { background?: string }>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${apiRoot}/colors?fields=event`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) throw await httpError(response);
    const result = await response.json() as { event?: Record<string, { background?: string }> };
    return result.event ?? {};
  } finally {
    clearTimeout(timeout);
  }
}
