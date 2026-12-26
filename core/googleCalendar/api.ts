import type { GoogleCreateBody } from './create';
import { callGoogle, GoogleCalendarHttpError, googleRefused, type GoogleCall, NotSent } from './http';
import { googleMeetRequest, googleMeetStatus, googleVideoLink } from './meet';
import type { ConferenceData, GoogleCalendar, GoogleEvent, GooglePushJob } from './types';

type Page<T> = { items?: T[]; nextPageToken?: string; nextSyncToken?: string };

const apiRoot = 'https://www.googleapis.com/calendar/v3';
const calendarFields = 'nextPageToken,items(id,summary,summaryOverride,timeZone,accessRole,backgroundColor,primary,defaultReminders(method,minutes),conferenceProperties(allowedConferenceSolutionTypes))';
const eventProperties = 'id,etag,iCalUID,status,recurringEventId,originalStartTime,summary,description,location,start,end,recurrence,visibility,transparency,eventType,outOfOfficeProperties,focusTimeProperties,workingLocationProperties,source,anyoneCanAddSelf,htmlLink,colorId,organizer(email,displayName,self),creator(email,displayName),reminders(useDefault,overrides(method,minutes)),attendees(email,displayName,organizer,self,optional,resource,responseStatus,comment,additionalGuests),attendeesOmitted,guestsCanModify,locked,guestsCanInviteOthers,guestsCanSeeOtherGuests,hangoutLink,conferenceData(createRequest(status),conferenceSolution,entryPoints,conferenceId,signature,notes),attachments(fileUrl,title,mimeType),extendedProperties';
const eventFields = `nextPageToken,nextSyncToken,items(${eventProperties})`;

async function httpError(response: Response) {
  if (response.status !== 403) return new GoogleCalendarHttpError(response.status);
  const body = await response.json().catch(() => undefined) as { error?: { errors?: { reason?: string }[] } } | undefined;
  return new GoogleCalendarHttpError(response.status, body?.error?.errors?.[0]?.reason);
}

/** One call to Google Calendar. A refusal keeps its status; anything else, as no internet, becomes the `offline` message. */
async function calendarCall<T>(token: string, path: string, offline: string, read: (response: Response) => Promise<T>, options?: GoogleCall) {
  try {
    return await callGoogle(token, `${apiRoot}${path}`, async response => {
      if (!response.ok) throw await httpError(response);
      return read(response);
    }, options);
  } catch (error) {
    if (error instanceof GoogleCalendarHttpError || error instanceof NotSent) throw error;
    throw new Error(offline);
  }
}

const eventsPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}/events`;
const eventPath = (calendarId: string, eventId: string) => `${eventsPath(calendarId)}/${encodeURIComponent(eventId)}`;

async function list<T>(token: string, path: string, parameters: Record<string, string>, completeSync = false) {
  const items: T[] = [];
  const seen = new Set<string>();
  let pageToken: string | undefined;
  do {
    const query = new URLSearchParams(parameters);
    if (pageToken) query.set('pageToken', pageToken);
    const page = await calendarCall(token, `${path}?${query}`, 'Não foi possível ler o Google Agenda. Confira a internet e tente novamente.', async response => {
      const answer = await response.json() as Page<T>;
      if (!answer || typeof answer !== 'object' || (answer.items && !Array.isArray(answer.items))) throw new Error();
      return answer;
    });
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

export const listGoogleCalendars = (token: string) => list<GoogleCalendar>(token, '/users/me/calendarList', {
  showHidden: 'true', maxResults: '250', fields: calendarFields,
});

export async function listGoogleChanges(token: string, calendarId: string, previousToken?: string | null) {
  const path = eventsPath(calendarId);
  const parameters = { singleEvents: 'false', showDeleted: 'true', maxResults: '2500', fields: eventFields };
  if (previousToken) {
    try {
      return { ...await list<GoogleEvent>(token, path, { ...parameters, syncToken: previousToken }, true), full: false };
    } catch (error) {
      // 410 is an old cursor and 400 one Google does not recognize: either way, only the whole agenda gives another.
      if (!googleRefused(error, 400, 410)) throw error;
    }
  }
  return { ...await list<GoogleEvent>(token, path, parameters, true), full: true };
}

type EventWrite = { method: 'POST' | 'PATCH'; body: GoogleCreateBody | { conferenceData: ConferenceData } | GooglePushJob['body'] | Record<string, never>;
  etag?: string; notify?: boolean; query?: Record<string, string> };
async function requestGoogleEvent(token: string, path: string, write?: EventWrite) {
  const { quietGuests, edited: _edited, ...body } = (write?.body ?? {}) as GoogleCreateBody;
  const query = new URLSearchParams({ fields: eventProperties });
  if (write && body.eventType !== 'outOfOffice') {
    query.set('sendUpdates', write.notify || write.method === 'POST' && body.attendees?.length && !quietGuests ? 'all' : 'none');
  }
  // Sending conferenceData, even null to remove the call, needs the conference version.
  if (body.conferenceData !== undefined) query.set('conferenceDataVersion', '1');
  for (const [key, value] of Object.entries(write?.query ?? {})) query.set(key, value);
  if (body.attachments?.length) query.set('supportsAttachments', 'true');
  return calendarCall(token, `${path}?${query}`, 'Não foi possível confirmar a resposta do Google Agenda. Confira a internet.', async response => {
    const event = await response.json() as GoogleEvent;
    if (!event?.id) throw new Error();
    return event;
  }, write ? { method: write.method, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(write.etag ? { 'If-Match': write.etag } : {}) } } : undefined);
}

/** Creates an event. `earlier` when Google already had it from a previous try, whose answer did not reach the phone: it is then as it was sent that time. */
export async function createGoogleEvent(token: string, calendarId: string, body: GoogleCreateBody) {
  try {
    return { event: await requestGoogleEvent(token, eventsPath(calendarId), { method: 'POST', body }), earlier: false };
  } catch (error) {
    if (!googleRefused(error, 409)) throw error;
    return { event: await requestGoogleEvent(token, eventPath(calendarId, body.id)), earlier: true };
  }
}

export async function addGoogleMeetConference(token: string, calendarId: string, eventId: string, requestId: string) {
  const path = eventPath(calendarId, eventId);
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
 * Writes the fields the user changed in the Life. A patch touches only those, so a change made meanwhile to anything
 * else of the event in Google is kept. The guests are e-mailed only if asked.
 */
export async function patchGoogleEvent(token: string, calendarId: string, eventId: string, body: GooglePushJob['body'], notify = false) {
  return withOccurrenceLookup(token, calendarId, eventId, async id => {
    const event = await requestGoogleEvent(token, eventPath(calendarId, id), { method: 'PATCH', body, notify });
    if (event.id !== id) throw new Error('O Google Agenda retornou outro evento para esta alteração.');
    return event;
  });
}

/** Moves an event, or a whole series, to another agenda, as Google Agenda's agenda field does. Returns it as the new agenda has it. */
export async function moveGoogleEvent(token: string, calendarId: string, eventId: string, destination: string, notify = false) {
  return requestGoogleEvent(token, `${eventPath(calendarId, eventId)}/move`,
    { method: 'POST', body: {}, notify, query: { destination } });
}

/** Whether an agenda has this event. */
export async function googleAgendaHas(token: string, calendarId: string, eventId: string) {
  try {
    return (await requestGoogleEvent(token, eventPath(calendarId, eventId))).status !== 'cancelled';
  } catch (error) {
    if (googleRefused(error, 404, 410)) return false;
    throw error;
  }
}

/** Deletes an event, or one occurrence of a series, in Google, e-mailing the guests only if asked. One already gone counts as deleted. */
export async function deleteGoogleEvent(token: string, calendarId: string, eventId: string, notify = false) {
  await withOccurrenceLookup(token, calendarId, eventId, async id => {
    try {
      await calendarCall(token, `${eventPath(calendarId, id)}?sendUpdates=${notify ? 'all' : 'none'}`,
        'Não foi possível falar com o Google Agenda. Confira a internet e tente de novo.', async () => undefined, { method: 'DELETE' });
    } catch (error) {
      if (!googleRefused(error, 410)) throw error;
    }
  });
}

async function withOccurrenceLookup<T>(token: string, calendarId: string, eventId: string, run: (id: string) => Promise<T>) {
  try {
    return await run(eventId);
  } catch (error) {
    // An occurrence of a series is addressed by the series and its original start. If Google names it otherwise,
    // the Life finds it among the series' occurrences by that start.
    const instance = /^(.+)_(\d{8})(T\d{6}Z)?$/.exec(eventId);
    if (!googleRefused(error, 404) || !instance) throw error;
    const [, seriesId, day, time] = instance;
    const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`;
    const originalStart = time ? `${date}T${time.slice(1, 3)}:${time.slice(3, 5)}:${time.slice(5, 7)}Z` : date;
    const found = await findGoogleInstance(token, `${eventPath(calendarId, seriesId)}/instances`, originalStart);
    if (!found || found === eventId) throw error;
    return run(found);
  }
}

async function findGoogleInstance(token: string, path: string, originalStart: string) {
  const query = new URLSearchParams({ originalStart, showDeleted: 'false', fields: 'items(id)' });
  const { items } = await calendarCall(token, `${path}?${query}`, '', async response => await response.json() as { items?: { id?: string }[] })
    .catch(() => ({ items: undefined }));
  return items?.length === 1 ? items[0].id : undefined;
}

export async function listGoogleEventColors(token: string): Promise<Record<string, { background?: string }>> {
  const { event } = await calendarCall(token, '/colors?fields=event', 'Não foi possível ler as cores do Google Agenda.',
    async response => await response.json() as { event?: Record<string, { background?: string }> }, { timeout: 8_000 });
  return event ?? {};
}
