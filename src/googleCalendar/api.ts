import type { GoogleCreateBody } from './create';

export type GoogleDate = { date?: string; dateTime?: string; timeZone?: string };
export type GoogleReminder = { method?: string; minutes?: number };
export type GoogleAttendee = {
  email?: string; displayName?: string; organizer?: boolean; optional?: boolean; resource?: boolean; responseStatus?: string; comment?: string;
};
export type GoogleAttachment = { fileUrl?: string; title?: string; mimeType?: string };
export type GooglePerson = { email?: string; displayName?: string };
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
const eventProperties = 'id,etag,iCalUID,status,recurringEventId,originalStartTime,summary,description,location,start,end,recurrence,visibility,transparency,eventType,outOfOfficeProperties(autoDeclineMode),htmlLink,colorId,organizer(email,displayName),creator(email,displayName),reminders(useDefault,overrides(method,minutes)),attendees(email,displayName,organizer,optional,resource,responseStatus,comment),attendeesOmitted,hangoutLink,conferenceData(createRequest(status),conferenceSolution(key),entryPoints(entryPointType,uri,label)),attachments(fileUrl,title,mimeType),extendedProperties(private)';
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

type EventWrite = { method: 'POST' | 'PATCH'; body: GoogleCreateBody | { conferenceData: ConferenceData }; etag?: string };
async function requestGoogleEvent(token: string, path: string, write?: EventWrite) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const body = write?.body;
    const query = new URLSearchParams({ fields: eventProperties });
    if (body && (!('eventType' in body) || body.eventType !== 'outOfOffice')) {
      query.set('sendUpdates', write?.method === 'POST' && 'attendees' in body && body.attendees?.length ? 'all' : 'none');
    }
    if (body?.conferenceData) query.set('conferenceDataVersion', '1');
    const response = await fetch(`${apiRoot}${path}?${query}`, {
      method: write?.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(write ? { 'Content-Type': 'application/json' } : {}),
        ...(write?.etag ? { 'If-Match': write.etag } : {}),
      },
      ...(write ? { body: JSON.stringify(write.body) } : {}), signal: controller.signal,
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
