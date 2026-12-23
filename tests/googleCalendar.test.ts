import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { parseCalendarFile } from '../src/model/calendarImport';
import { listGoogleChanges } from '../src/googleCalendar/api';
import type { GoogleEvent } from '../src/googleCalendar/types';
import { keepLocalGooglePreferences, mergeGoogleEvents, projectGoogleCalendar } from '../src/googleCalendar/projection';
import { occurrences } from '../src/model';
import { alertJobs } from './support/alerts';

const calendar = { id: 'work@example.com', summary: 'Trabalho', timeZone: 'America/New_York' };
const master: GoogleEvent = {
  id: 'series', iCalUID: 'series@example.com', summary: 'Aula',
  start: { dateTime: '2026-03-01T09:00:00-05:00', timeZone: calendar.timeZone },
  end: { dateTime: '2026-03-01T10:00:00-05:00', timeZone: calendar.timeZone },
  recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'],
};
const override: GoogleEvent = {
  id: 'override', recurringEventId: master.id, iCalUID: master.iCalUID,
  originalStartTime: { dateTime: '2026-03-15T09:00:00-04:00', timeZone: calendar.timeZone },
  start: { dateTime: '2026-03-16T13:00:00-04:00' }, end: { dateTime: '2026-03-16T14:00:00-04:00' },
  summary: 'Aula reagendada',
};
const cancelled: GoogleEvent = {
  id: 'cancelled', recurringEventId: master.id, status: 'cancelled', originalStartTime: { dateTime: '2026-03-08T09:00:00-04:00' },
};
const single: GoogleEvent = { id: 'single', iCalUID: 'single@example.com', start: { date: '2024-06-01' }, end: { date: '2024-06-03' } };

afterEach(() => vi.unstubAllGlobals());

it('paginates calendar changes and starts a complete sync after an expired cursor', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 410 }))
    .mockResolvedValueOnce(Response.json({ items: [single], nextPageToken: 'page2' }))
    .mockResolvedValueOnce(Response.json({ items: [master], nextSyncToken: 'new-token' }));
  vi.stubGlobal('fetch', fetch);
  const result = await listGoogleChanges('fixture-not-a-token', calendar.id, 'invalid');
  expect(result).toEqual({ full: true, items: [single, master], nextSyncToken: 'new-token' });
  const urls = fetch.mock.calls.map(([url]) => new URL(url));
  expect(urls[0].searchParams.get('syncToken')).toBe('invalid');
  expect(urls[1].searchParams.has('syncToken')).toBe(false);
  expect(urls[2].searchParams.get('pageToken')).toBe('page2');
  for (const url of urls) {
    expect(url.searchParams.get('singleEvents')).toBe('false');
    expect(url.searchParams.get('showDeleted')).toBe('true');
    expect(url.searchParams.has('timeMin')).toBe(false);
  }
});

it('keeps the cursor unchanged if a later page fails', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ items: [single], nextPageToken: 'page2' }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetch);
  await expect(listGoogleChanges('fixture-not-a-token', calendar.id, 'previous')).rejects.toThrow('não respondeu');
  expect(new URL(fetch.mock.calls[1][0]).searchParams.get('syncToken')).toBe('previous');
});

it('mirrors history, recurrence, cancellations and moved instances with the same IDs as a ZIP', () => {
  const ics = `BEGIN:VCALENDAR
VERSION:2.0
X-WR-CALNAME:Trabalho
X-WR-TIMEZONE:America/New_York
BEGIN:VEVENT
UID:series@example.com
SUMMARY:Aula
DTSTART;TZID=America/New_York:20260301T090000
DTEND;TZID=America/New_York:20260301T100000
RRULE:FREQ=WEEKLY;COUNT=4
END:VEVENT
BEGIN:VEVENT
UID:series@example.com
RECURRENCE-ID;TZID=America/New_York:20260315T090000
DTSTART:20260316T170000Z
DTEND:20260316T180000Z
END:VEVENT
BEGIN:VEVENT
UID:single@example.com
DTSTART;VALUE=DATE:20240601
DTEND;VALUE=DATE:20240603
END:VEVENT
END:VCALENDAR`;
  const [imported] = parseCalendarFile(`${calendar.id}.ics`, new TextEncoder().encode(ics));
  const result = projectGoogleCalendar(calendar, [master, override, cancelled, single]);
  expect(result.calendar.id).toBe(imported.calendar.id);
  expect(new Set(result.entries.map(entry => entry.id))).toEqual(new Set(imported.groups.flat().map(entry => entry.id)));
  const original = result.entries.find(entry => entry.title === 'Aula')!;
  const start = DateTime.fromISO('2026-03-01', { zone: 'UTC' });
  expect(occurrences(original, start, start.plus({ months: 1 })).map(o => o.start.toUTC().toISO())).toEqual([
    '2026-03-01T14:00:00.000Z', '2026-03-22T13:00:00.000Z',
  ]);
  expect(result.entries.find(entry => entry.allDay)?.startDay).toBe('2024-06-01');
  expect(alertJobs(result.entries, [result.calendar], start)).toEqual([]);
});

it('drops a deleted series and its exceptions while retaining independent events', () => {
  expect(mergeGoogleEvents([master, override, cancelled, single], [{ id: master.id, status: 'cancelled' }])).toEqual([single]);
});

it('sincroniza todos os avisos de tela, os detalhes de participantes e múltiplos anexos', () => {
  const defaults = [{ method: 'popup', minutes: 30 }];
  const reminders = [3, 2, 1, 28].map(days => ({ method: 'popup', minutes: days * 1440 }))
    .concat({ method: 'email', minutes: 5 });
  const attendees = [{ email: 'guest@example.com', displayName: 'Convidado', responseStatus: 'accepted' }];
  const attachments = [
    { title: 'Pauta', fileUrl: 'https://drive.google.com/open?id=first' },
    { title: 'Notas', fileUrl: 'https://drive.google.com/open?id=second' },
  ];
  const event = { ...single, start: { date: '2027-04-01' }, end: { date: '2027-04-02' },
    organizer: { email: 'test@example.com' }, attachments, attendees, colorId: '7',
    hangoutLink: 'https://meet.google.com/abc-defg-hij', reminders: { useDefault: false, overrides: reminders } };
  const source = { ...calendar, defaultReminders: defaults };
  const projected = projectGoogleCalendar(source, [event], [], { '7': { background: '#102030' } });
  const [entry] = projected.entries;
  expect(entry).toMatchObject({ mode: 'notification', offsets: [1440, 2880, 4320, 40320], meeting: event.hangoutLink,
    guests: attendees[0].email, googleDetails: { attendees, attachments, reminders, organizer: event.organizer, color: '#102030' } });
  expect(alertJobs([entry], [{ ...projected.calendar, notify: true }], DateTime.fromISO('2027-03-01T00:00Z'))).toHaveLength(4);
  expect(projectGoogleCalendar(source, [{ ...event, reminders: { useDefault: false } }]).entries[0].mode).toBe('silent');
  // Without a zone of its own, an event is in its agenda's, and not in UTC, where the editor would show another hour.
  expect(projectGoogleCalendar({ ...source, timeZone: 'America/Sao_Paulo' }, [{ ...event, start: { dateTime: '2027-04-01T13:00:00Z' }, end: { dateTime: '2027-04-01T14:00:00Z' } }]).entries[0])
    .toMatchObject({ zone: 'America/Sao_Paulo', startDay: '2027-04-01', startTime: '10:00', endTime: '11:00' });
  const inherited = projectGoogleCalendar(source, [{ ...event, reminders: { useDefault: true } }]).entries[0];
  // A reminder 30 minutes before an all-day event is 1 day before at 23:30, as Google Agenda shows it.
  expect(inherited).toMatchObject({ offsets: [1440], notificationTime: '23:30' });
  expect(keepLocalGooglePreferences(inherited, entry).offsets).toEqual([1440]);
  expect(keepLocalGooglePreferences(inherited, { ...entry, mode: 'silent', offsets: [], googleAlertOverride: true }).mode).toBe('silent');
  expect(keepLocalGooglePreferences(inherited, { ...entry, mode: 'alarm', alarms: [], googleAlertOverride: false }))
    .toMatchObject({ mode: 'alarm', notifyWithAlarm: true, offsets: [1440] });
  expect(keepLocalGooglePreferences(inherited, { ...entry, googleDetails: undefined, mode: 'silent', offsets: [], notificationTime: undefined }).offsets)
    .toEqual([1440]);
});
