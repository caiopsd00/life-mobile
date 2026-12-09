import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { freshEntry, type Calendar } from '../src/model';
import { addGoogleMeetConference, createGoogleEvent, type GoogleEvent } from '../src/googleCalendar/api';
import { confirmedOutOfOffice, googleCreateBody, isLifeCreation, isWorkspaceAccount, preferredOutOfOfficeCalendar } from '../src/googleCalendar/create';
import { projectGoogleCalendar } from '../src/googleCalendar/projection';

const entry = {
  ...freshEntry('life-local', 'calendar', '2028-04-05'), title: 'Novo evento',
  startDay: '2028-04-05', endDay: '2028-04-06', zone: 'America/Sao_Paulo', allDay: true,
  frequency: 'weekly' as const, interval: 2, weekdays: [3, 5], until: '2028-05-31',
  guests: 'guest@example.com', attachment: 'https://example.com/file', meeting: 'https://example.com/call',
};

beforeEach(() => {
  vi.stubEnv('EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN', 'corp.example.com');
  vi.stubEnv('EXPO_PUBLIC_LIFE_WORKSPACE_LABEL', 'Empresa de teste');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('creates a repeatable ID, preserves all-day dates and recurrence, and keeps private Life details local', () => {
  const event = googleCreateBody(entry);
  expect(googleCreateBody({ ...entry, title: 'Editado' }).id).toBe(event.id);
  expect(event.id).toMatch(/^[0-9a-v]{5,1024}$/);
  expect(event.start).toEqual({ date: '2028-04-05' });
  expect(event.end).toEqual({ date: '2028-04-07' });
  expect(event.recurrence).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=WE,FR;UNTIL=20280531']);
  expect(event.reminders).toEqual({ useDefault: false });
  expect(event).not.toHaveProperty('attendees');
  expect(event).not.toHaveProperty('attachments');
  expect(event).not.toHaveProperty('hangoutLink');
  expect(event).not.toHaveProperty('conferenceData');
});

it('requests a unique Google Meet only when opted in and projects the finished video link', async () => {
  const draft = googleCreateBody(entry, true);
  expect(draft.conferenceData).toEqual({
    createRequest: { requestId: draft.id, conferenceSolutionKey: { type: 'hangoutsMeet' } },
  });
  expect(googleCreateBody({ ...entry, id: 'other' }, true).conferenceData?.createRequest?.requestId).not.toBe(draft.id);
  expect(googleCreateBody({ ...entry, kind: 'away' }, true)).not.toHaveProperty('conferenceData');
  const pending = { ...draft, conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
  const fetch = vi.fn().mockResolvedValue(Response.json(pending));
  vi.stubGlobal('fetch', fetch);
  await createGoogleEvent('fixture-token', 'calendar', draft);
  const [url, request] = fetch.mock.calls[0];
  expect(new URL(url).searchParams.get('conferenceDataVersion')).toBe('1');
  expect(new URL(url).searchParams.get('sendUpdates')).toBe('none');
  expect(JSON.parse(request.body)).not.toHaveProperty('attendees');
  const calendar = { id: 'calendar', timeZone: 'America/Sao_Paulo' };
  expect(projectGoogleCalendar(calendar, [pending]).entries[0])
    .toMatchObject({ googleEventId: draft.id, googleMeetStatus: 'pending', meeting: '' });
  const linked = { ...pending, conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }] } };
  expect(projectGoogleCalendar(calendar, [linked]).entries[0]).toMatchObject({ meeting: 'https://meet.google.com/abc-defg-hij' });
});

it('adds Meet to an existing event with a conditional conference-only patch', async () => {
  const current = { id: 'event', etag: '"current"', summary: 'Reunião', attendees: [{ email: 'guest@example.com' }] };
  const pending = { ...current, conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(current)).mockResolvedValueOnce(Response.json(pending))
    .mockResolvedValueOnce(Response.json(pending));
  vi.stubGlobal('fetch', fetch);
  expect(await addGoogleMeetConference('fixture-token', 'calendar', current.id, 'new-request')).toEqual(pending);
  const [url, request] = fetch.mock.calls[1];
  expect(request.method).toBe('PATCH');
  expect(request.headers['If-Match']).toBe(current.etag);
  expect(new URL(url).searchParams.get('conferenceDataVersion')).toBe('1');
  expect(new URL(url).searchParams.get('sendUpdates')).toBe('none');
  expect(JSON.parse(request.body)).toEqual({ conferenceData: {
    createRequest: { requestId: 'new-request', conferenceSolutionKey: { type: 'hangoutsMeet' } },
  } });
  expect(await addGoogleMeetConference('fixture-token', 'calendar', current.id, 'retry')).toEqual(pending);
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'PATCH', 'GET']);
});

it('looks up the same event on a conflict after an uncertain delivery', async () => {
  const draft = googleCreateBody(entry);
  const returned = { ...draft, iCalUID: 'google-event@example.com' };
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 409 })).mockResolvedValueOnce(Response.json(returned));
  vi.stubGlobal('fetch', fetch);
  expect(await createGoogleEvent('fixture-token', 'google@example.com', draft)).toEqual(returned);
  const url = new URL(fetch.mock.calls[0][0]);
  expect(fetch.mock.calls[0][1].method).toBe('POST');
  expect(url.searchParams.get('sendUpdates')).toBe('none');
  expect(fetch.mock.calls[1][1].method).toBe('GET');
  expect(new URL(fetch.mock.calls[1][0]).pathname.endsWith(`/${draft.id}`)).toBe(true);
  expect(isLifeCreation(returned, draft.id)).toBe(true);
  expect(isLifeCreation({ ...returned, extendedProperties: undefined }, draft.id)).toBe(false);
});

it('reuses the local ID on the first Google read and ties a moved occurrence to that ID', () => {
  const body = googleCreateBody(entry);
  const event = { ...body, iCalUID: 'google-event@example.com' };
  const moved: GoogleEvent = {
    id: 'override', recurringEventId: event.id, iCalUID: event.iCalUID, originalStartTime: { date: '2028-04-07' },
    start: { date: '2028-04-08' }, end: { date: '2028-04-10' }, summary: 'Reagendado',
  };
  const links = [{ remoteId: event.id, entryId: entry.id, confirmed: 0 }];
  const calendar = { id: 'google@example.com', summary: 'Google', timeZone: 'America/Sao_Paulo' };
  const result = projectGoogleCalendar(calendar, [event, moved], links);
  expect(result.entries.find(item => item.googleCreated)?.id).toBe(entry.id);
  expect(result.entries.find(item => item.title === 'Reagendado')).toMatchObject({ icalParentId: entry.id, googleEventId: moved.id });
  const unrelated = projectGoogleCalendar(calendar, [{ ...event, extendedProperties: undefined }], links);
  expect(unrelated.entries[0].id).not.toBe(entry.id);
});

it('prefere a agenda identificada pelo Google e só usa o nome local para o rascunho offline', () => {
  const local: Calendar = { id: 'local', name: 'Empresa de teste', color: '#cae211', mode: 'silent', visible: true };
  const misleading: Calendar = { ...local, id: 'personal', googleSource: 'personal@example.com', googlePrimaryAccount: 'personal@example.com' };
  const corporate: Calendar = { ...local, id: 'work', name: 'Trabalho', googleSource: 'work@corp.example.com', googlePrimaryAccount: 'work@corp.example.com' };
  expect(preferredOutOfOfficeCalendar([misleading, local, corporate])).toBe(corporate);
  expect(preferredOutOfOfficeCalendar([misleading, local])).toBe(local);
  expect(preferredOutOfOfficeCalendar([misleading])).toBeUndefined();
  expect(preferredOutOfOfficeCalendar([corporate, { ...corporate, id: 'other', googlePrimaryAccount: 'another@corp.example.com' }])).toBeUndefined();
});

it('envia Fora do escritório com recusa só para novos conflitos e mantém o bloqueio de dia inteiro', async () => {
  const away = { ...entry, kind: 'away' as const, busy: false };
  const body = googleCreateBody(away);
  expect(body).toMatchObject({
    eventType: 'outOfOffice', transparency: 'opaque',
    start: { dateTime: '2028-04-05T00:00:00-03:00', timeZone: 'America/Sao_Paulo' },
    end: { dateTime: '2028-04-07T00:00:00-03:00', timeZone: 'America/Sao_Paulo' },
    outOfOfficeProperties: { autoDeclineMode: 'declineOnlyNewConflictingInvitations' },
  });
  expect(body.recurrence).toEqual(['RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=MO;BYDAY=WE,FR;UNTIL=20280601T025959Z']);
  expect(body).not.toHaveProperty('attendees');
  expect(googleCreateBody({ ...away, awayDeclineNew: false }).outOfOfficeProperties?.autoDeclineMode).toBe('declineNone');
  expect(googleCreateBody(entry)).not.toHaveProperty('outOfOfficeProperties');

  const fetch = vi.fn().mockResolvedValue(Response.json(body));
  vi.stubGlobal('fetch', fetch);
  const remote = await createGoogleEvent('fixture-token', 'person@corp.example.com', body);
  expect(confirmedOutOfOffice(remote, body)).toBe(true);
  expect(confirmedOutOfOffice({ ...remote, outOfOfficeProperties: { autoDeclineMode: 'declineAllConflictingInvitations' } }, body)).toBe(false);
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get('sendUpdates')).toBeNull();
  const projected = projectGoogleCalendar({ id: 'person@corp.example.com' }, [remote], [{ remoteId: remote.id, entryId: entry.id, confirmed: 1 }]);
  expect(projected.entries[0]).toMatchObject({ id: entry.id, kind: 'away' });
});

it('envia convites somente quando confirmado e confirma uma tentativa anterior sem reenviar', async () => {
  const draft = googleCreateBody({ ...entry, guests: 'Guest@example.com; guest@example.com, other@example.org' }, true, true);
  expect(draft.attendees).toEqual([{ email: 'Guest@example.com' }, { email: 'other@example.org' }]);
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 409 })).mockResolvedValueOnce(Response.json(draft));
  vi.stubGlobal('fetch', fetch);
  await expect(createGoogleEvent('test-token', 'calendar', draft)).resolves.toEqual(draft);
  const [post, get] = fetch.mock.calls;
  expect(new URL(post[0]).searchParams.get('sendUpdates')).toBe('all');
  expect(JSON.parse(post[1].body).attendees).toEqual(draft.attendees);
  expect(get[1].method).toBe('GET');
  expect(new URL(get[0]).searchParams.has('sendUpdates')).toBe(false);
  expect(() => googleCreateBody({ ...entry, guests: 'nome sem e-mail' }, false, true)).toThrow('e-mail válido');
});

it('recognizes already published events with the old creation marker', () => {
  const id = 'old-remote-id';
  expect(isLifeCreation({ id, extendedProperties: { private: { vidaCreation: id } } }, id)).toBe(true);
});

it('restricts Workspace automation to the configured domain', () => {
  expect(isWorkspaceAccount(' owner@corp.example.com ')).toBe(true);
  expect(isWorkspaceAccount('owner@outside.corp.example.com')).toBe(false);
  vi.stubEnv('EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN', '');
  expect(isWorkspaceAccount('owner@corp.example.com')).toBe(false);
});
