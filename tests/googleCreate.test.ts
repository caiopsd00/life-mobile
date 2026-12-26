import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { freshEntry, type Calendar } from '../core/model';
import { addGoogleMeetConference, createGoogleEvent } from '../core/googleCalendar/api';
import type { GoogleEvent } from '../core/googleCalendar/types';
import {
  confirmedOutOfOffice, googleCreateBody, isLifeCreation, isWorkspaceAccount, preferredOutOfOfficeCalendar,
} from '../core/googleCalendar/create';
import { projectGoogleCalendar } from '../core/googleCalendar/projection';
import { googleAllDayOffsets } from '../core/googleCalendar/update';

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
  expect(event.reminders).toEqual({ useDefault: false, overrides: [] });
  expect(event).not.toHaveProperty('attendees');
  expect(event).not.toHaveProperty('attachments');
  expect(event).not.toHaveProperty('hangoutLink');
  expect(event).not.toHaveProperty('conferenceData');
});

it('leva as notificações e a cor do Life ao Google e recusa o que o Google não guarda', async () => {
  const timed = { ...entry, allDay: false, frequency: 'none' as const, weekdays: [], until: '', startTime: '10:00', endTime: '11:00',
    endDay: entry.startDay, mode: 'notification' as const, offsets: [10, 60], color: '#dc2127' };
  expect(googleCreateBody(timed)).toMatchObject({ colorId: '11',
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 10 }, { method: 'popup', minutes: 60 }] } });
  expect(googleCreateBody({ ...timed, color: '#cae211' })).not.toHaveProperty('colorId');
  expect(() => googleCreateBody({ ...timed, offsets: [0, 5, 10, 15, 20, 25] })).toThrow(/até 5 notificações/);
  // An all-day event starts at midnight: "1 day before at 09:00" is 900 minutes; "on the day at 09:00" cannot reach Google.
  const day = { ...timed, allDay: true, endDay: timed.startDay, notificationTime: '09:00', offsets: [1440] };
  expect(googleCreateBody(day).reminders).toEqual({ useDefault: false, overrides: [{ method: 'popup', minutes: 900 }] });
  expect(() => googleCreateBody({ ...day, offsets: [0] })).toThrow(/meia-noite/);
  expect(googleAllDayOffsets({ ...day, offsets: [0, 2880] })).toEqual([1440, 2880]);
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
  expect(await createGoogleEvent('fixture-token', 'google@example.com', draft)).toEqual({ event: returned, earlier: true });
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
  const { event: remote } = await createGoogleEvent('fixture-token', 'person@corp.example.com', body);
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
  await expect(createGoogleEvent('test-token', 'calendar', draft)).resolves.toEqual({ event: draft, earlier: true });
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

it('acha no Google a ocorrência pelo início original quando o id calculado não existe', async () => {
  const { patchGoogleEvent } = await import('../core/googleCalendar/api');
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: { errors: [{ reason: 'notFound' }] } }, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: 'series_r1' }] }))
    .mockResolvedValueOnce(Response.json({ id: 'series_r1', summary: 'Só hoje' }));
  vi.stubGlobal('fetch', fetch);
  await expect(patchGoogleEvent('token', 'work', 'series_20350303T130000Z', { summary: 'Só hoje' })).resolves.toMatchObject({ id: 'series_r1' });
  expect(String(fetch.mock.calls[1][0])).toContain('/events/series/instances?originalStart=2035-03-03T13%3A00%3A00Z');
  expect(String(fetch.mock.calls[2][0])).toContain('/events/series_r1?');
});

it('avisa os participantes só quando pedido, ao excluir e ao alterar, e aceita evento já excluído', async () => {
  const { deleteGoogleEvent, moveGoogleEvent, patchGoogleEvent } = await import('../core/googleCalendar/api');
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 410 }))
    .mockResolvedValueOnce(Response.json({ id: 'once' })).mockResolvedValueOnce(Response.json({ id: 'once' }));
  vi.stubGlobal('fetch', fetch);
  await deleteGoogleEvent('token', 'work', 'once');
  await deleteGoogleEvent('token', 'work', 'once', true);
  await patchGoogleEvent('token', 'work', 'once', { attendees: [{ email: 'guest@example.com' }] }, true);
  expect(fetch.mock.calls[0][0]).toBe('https://www.googleapis.com/calendar/v3/calendars/work/events/once?sendUpdates=none');
  expect(fetch.mock.calls[0][1].method).toBe('DELETE');
  expect(fetch.mock.calls[1][0]).toContain('sendUpdates=all');
  expect(new URL(fetch.mock.calls[2][0]).searchParams.get('sendUpdates')).toBe('all');
  // Moving to another agenda is Google's own move, quiet unless asked.
  await moveGoogleEvent('token', 'work', 'once', 'home@example.com');
  const moved = new URL(fetch.mock.calls[3][0]);
  expect([moved.pathname, moved.searchParams.get('destination'), moved.searchParams.get('sendUpdates'), fetch.mock.calls[3][1].method])
    .toEqual(['/calendar/v3/calendars/work/events/once/move', 'home@example.com', 'none', 'POST']);
});

it('cria no Google com avisos por e-mail, convidados opcionais, permissões e repetição por vezes ou dia da semana', async () => {
  const { countedUntil, monthlyWeekOptions, occurrences } = await import('../core/model');
  const { repeatLabel } = await import('../core/alarms/alarmLabels');
  const timed = { ...entry, allDay: false, frequency: 'none' as const, weekdays: [], until: '', startTime: '10:00', endTime: '11:00', endDay: entry.startDay };
  const invited = googleCreateBody({ ...timed, guests: 'ana@example.com, bia@example.com', optionalGuests: ['BIA@example.com'],
    guestPermissions: { modify: true, invite: false, seeList: true }, emailReminders: [1440] }, false, true);
  expect(invited).toMatchObject({ attendees: [{ email: 'ana@example.com' }, { email: 'bia@example.com', optional: true }],
    guestsCanModify: true, guestsCanInviteOthers: false, reminders: { overrides: [{ method: 'email', minutes: 1440 }] } });
  expect(invited).not.toHaveProperty('guestsCanSeeOtherGuests');
  // 2028-04-12 is the 2nd Wednesday of April; five times ends on the 2nd Wednesday of August.
  const monthly = { ...timed, startDay: '2028-04-12', endDay: '2028-04-12', frequency: 'monthly' as const, interval: 1, monthlyWeek: 2, count: 5 };
  expect(googleCreateBody(monthly).recurrence).toEqual(['RRULE:FREQ=MONTHLY;INTERVAL=1;BYDAY=2WE;COUNT=5']);
  const until = countedUntil(monthly)!;
  expect(until).toBe('2028-08-09');
  expect(occurrences({ ...monthly, until }, DateTime.fromISO('2028-04-01'), DateTime.fromISO('2029-01-01')).map(item => item.day))
    .toEqual(['2028-04-12', '2028-05-10', '2028-06-14', '2028-07-12', '2028-08-09']);
  expect(repeatLabel(monthly)).toBe('Mensalmente · na 2ª quarta · 5 vezes');
  expect(monthlyWeekOptions('2028-04-26')).toEqual([4, -1]);
});

it('leva ao Google disponibilidade, visibilidade, Meet removido, e-mails, opcionais, permissões e a resposta a um convite', async () => {
  const { pushBody, stageGoogleEdit } = await import('../core/googleCalendar/update');
  const prior = { ...freshEntry('g', 'calendar', '2028-04-12'), title: 'Reunião', endDay: '2028-04-12', zone: 'America/Sao_Paulo',
    startTime: '10:00', endTime: '11:00', googleSource: 'work', googleEventId: 'ev', meeting: 'https://meet.google.com/abc', googleAlertOverride: false,
    googleDetails: { reminders: [{ method: 'email', minutes: 60 }], usesDefaultReminders: false,
      attendees: [{ email: 'me@example.com', organizer: true }, { email: 'ana@example.com', responseStatus: 'accepted' }] } };
  const { entry, pushed } = stageGoogleEdit(prior, { ...prior, busy: false, visibility: 'private', meeting: '', emailReminders: [60, 1440],
    optionalGuests: ['ana@example.com'], guestPermissions: { modify: true, invite: true, seeList: true } }, { writable: true, defaults: [] });
  expect(pushed).toBe(true);
  expect(entry.googlePush).toEqual({
    fields: { transparency: 'transparent', visibility: 'private', conferenceData: null, guestsCanModify: true },
    guests: { optional: { 'ana@example.com': true } },
    reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 60 }, { method: 'email', minutes: 1440 }] },
  });
  // A guest's answer goes alone, so Google changes only it, and reaches the organizer.
  const invitation = { ...prior, googleDetails: { ...prior.googleDetails, organizer: { email: 'boss@example.com' },
    attendees: [{ email: 'boss@example.com', organizer: true }, { email: 'me@example.com', responseStatus: 'needsAction' }] } };
  const { googlePush } = stageGoogleEdit(invitation, { ...invitation, googleResponse: { status: 'declined', comment: 'Viajando', email: 'ME@example.com' } },
    { writable: true, defaults: [] }).entry;
  expect(googlePush).toMatchObject({ notify: true });
  expect(pushBody(googlePush!, invitation.googleDetails.attendees)).toEqual({ attendeesOmitted: true,
    attendees: [{ email: 'me@example.com', responseStatus: 'declined', comment: 'Viajando' }] });
});

it('trata como organizador o evento de uma agenda secundária, que o Google assina com o endereço da própria agenda', async () => {
  const { editingRights } = await import('../core/googleCalendar/rights');
  const family = { id: 'familia', name: 'Família', color: '#60a5fa', mode: 'silent' as const, visible: true,
    googleSource: 'familia@group.calendar.google.com', googleWritable: true, googleWriteAccount: 'eu@empresa.com' };
  const event = { ...freshEntry('jantar', family.id, '2027-01-07'), googleSource: family.googleSource, googleEventId: 'jantar',
    googleDetails: { reminders: [], usesDefaultReminders: true, organizer: { email: family.googleSource } } };
  expect(editingRights(event, family)).toMatchObject({ organizes: true, movable: true, guests: true, locked: false });
  const invitation = { ...event, googleDetails: { ...event.googleDetails, organizer: { email: 'chefe@empresa.com' } } };
  expect(editingRights(invitation, family)).toMatchObject({ writable: true, organizes: false, movable: false, guests: false, locked: true });
  expect(editingRights(event, { ...family, googleWritable: false })).toMatchObject({ writable: false, movable: false, locked: true, block: undefined });
});

it('segue as permissões do Google: convidado sem permissão e evento travado não mudam título nem horário', async () => {
  const { googleEditBlock, googleEventEditable } = await import('../core/googleCalendar/rights');
  const { stageGoogleEdit } = await import('../core/googleCalendar/update');
  const owners = ['eu@empresa.com', 'eu@empresa.com'];
  const guest = { organizer: { email: 'Chefe@Empresa.com', displayName: 'Chefe' } };
  expect(googleEventEditable(undefined, owners)).toBe(true);
  expect(googleEventEditable({ organizer: { email: 'EU@empresa.com' } }, owners)).toBe(true);
  expect(googleEventEditable({ organizer: { email: 'time@group.calendar.google.com', self: true } }, owners)).toBe(true);
  expect(googleEventEditable({ ...guest, guestsCanModify: true }, owners)).toBe(true);
  expect(googleEditBlock(guest, owners)).toMatch(/só quem organiza este evento \(Chefe\)/);
  expect(googleEditBlock({ organizer: { email: 'eu@empresa.com' }, locked: true }, owners)).toMatch(/travou/);
  const prior = { ...freshEntry('g', 'calendar', '2028-04-12'), title: 'Daily', endDay: '2028-04-12', zone: 'America/Sao_Paulo',
    startTime: '10:00', endTime: '11:00', googleSource: 'work', googleEventId: 'ev', googleAlertOverride: false,
    googleDetails: { reminders: [], usesDefaultReminders: true, ...guest } };
  const blocked = googleEditBlock(guest, owners);
  expect(() => stageGoogleEdit(prior, { ...prior, startTime: '11:00', endTime: '12:00' }, { writable: true, defaults: [], blocked })).toThrow(/só quem organiza/);
  // The user's own notifications still go to Google.
  expect(stageGoogleEdit(prior, { ...prior, emailReminders: [60] }, { writable: true, defaults: [], blocked }).entry.googlePush)
    .toEqual({ reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 60 }] } });
});

it('troca os participantes do Google mantendo as respostas de quem fica, o organizador e as salas', async () => {
  const { guestChange, withGuestChange } = await import('../core/googleCalendar/update');
  const current = [{ email: 'me@example.com', organizer: true }, { email: 'Ana@example.com', responseStatus: 'accepted' },
    { email: 'bia@example.com' }, { email: 'sala@resource.calendar.google.com', resource: true }];
  expect(guestChange(current, ['ana@example.com', 'bia@example.com'], [])).toBeUndefined();
  expect(withGuestChange(current, guestChange(current, ['ana@example.com', 'caio@example.com'], [])))
    .toEqual([current[0], current[1], current[3], { email: 'caio@example.com' }]);
});

it('cria a parte nova de uma série dividida com os convidados sem convidá-los de novo', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ id: 'next' }));
  vi.stubGlobal('fetch', fetch);
  const body = { ...googleCreateBody({ ...freshEntry('next', 'work', '2035-03-05'), title: 'Rotina' }),
    attendees: [{ email: 'guest@example.com' }], quietGuests: true as const };
  await createGoogleEvent('token', 'work', body);
  const [url, request] = fetch.mock.calls[0];
  expect(new URL(url).searchParams.get('sendUpdates')).toBe('none');
  expect(JSON.parse(request.body)).not.toHaveProperty('quietGuests');
});
