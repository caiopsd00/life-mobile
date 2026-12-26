import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { textLinks } from '../core/shared/text';
import { plainDescription } from '../core/googleCalendar/description';
import { parseCalendarFile } from '../core/model/calendarImport';
import { listGoogleChanges } from '../core/googleCalendar/api';
import type { GoogleEvent } from '../core/googleCalendar/types';
import { keepLocalGooglePreferences, mergeGoogleEvents, projectGoogleCalendar } from '../core/googleCalendar/projection';
import { occurrences } from '../core/model';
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

it.each([410, 400])('paginates calendar changes and starts a complete sync after a cursor Google refuses (%s)', async status => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status }))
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

it('desiste na leitura completa se o Google também a recusa, sem insistir', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 400 }));
  vi.stubGlobal('fetch', fetch);
  await expect(listGoogleChanges('fixture-not-a-token', calendar.id, 'invalid')).rejects.toThrow('não respondeu');
  expect(fetch).toHaveBeenCalledTimes(2);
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

it('termina na hora marcada quando atravessa a virada do horário de verão, também se a série começou nela', () => {
  const night = (day: string, next: string, offsets: [string, string]): GoogleEvent => ({ id: 'plantao', summary: 'Plantão', recurrence: ['RRULE:FREQ=DAILY;COUNT=3'],
    start: { dateTime: `${day}T22:00:00${offsets[0]}`, timeZone: calendar.timeZone }, end: { dateTime: `${next}T06:00:00${offsets[1]}`, timeZone: calendar.timeZone } });
  const nights = (event: GoogleEvent, from: string) => occurrences(projectGoogleCalendar(calendar, [event]).entries[0]!, DateTime.fromISO(from), DateTime.fromISO(from).plus({ days: 7 }))
    .map(({ start, end }) => `${start.setZone(calendar.timeZone).toFormat('dd HH:mm')}-${end.setZone(calendar.timeZone).toFormat('dd HH:mm')}`);
  // New York goes ahead in the early hours of March 8 and back in those of November 1.
  expect(nights(night('2026-03-06', '2026-03-07', ['-05:00', '-05:00']), '2026-03-05')).toEqual(['06 22:00-07 06:00', '07 22:00-08 06:00', '08 22:00-09 06:00']);
  expect(nights(night('2026-10-31', '2026-11-01', ['-04:00', '-05:00']), '2026-10-30')).toEqual(['31 22:00-01 06:00', '01 22:00-02 06:00', '02 22:00-03 06:00']);
});

it.each([
  ['<p>Um</p>\n<p>Dois <i>juntos</i></p>\n<ol>\n<li>a</li>\n<li><p>b</p><ul><li>c</li></ul></li>\n</ol>Fim', 'Um\nDois juntos\n1. a\n2. b\n  • c\nFim'],
  ['Um<br class="x">Dois<img src="https://exemplo.com/a.png"><section>Três</section>', 'Um\nDois\nTrês'],
  ['Mesa &lt;2&gt;&nbsp;&amp; caf&eacute; &#39;novo&#39;<br><br><br>Até', 'Mesa <2> & café \'novo\'\n\nAté'],
  ['<a href="https://www.google.com/url?q=https://exemplo.com/a%3Fb%3D1&amp;sa=D">Mapa</a>, <a href="https://exemplo.com/">exemplo.com</a>, <a href="mailto:eu@exemplo.com">eu@exemplo.com</a>',
    'Mapa (https://exemplo.com/a?b=1), https://exemplo.com/, eu@exemplo.com'],
  ...['a<b e c>d', 'R&D; 3 < 4 > 2', 'Eu <eu@exemplo.com>', 'use <b> no título', 'https://exemplo.com/?a=1&lt=2', ' duas\n\n\n\nlinhas '].map(text => [text, text]),
])('lê a descrição do Google como texto: %s', (description, text) => expect(plainDescription(description)).toBe(text));

it('acha os links escritos numa descrição', () => {
  expect(textLinks('Mapa (https://exemplo.com/a?b=1), veja https://exemplo.com/wiki/Rio_(cidade). Cidade (https://exemplo.com/wiki/Lagos_(cidade)). [https://exemplo.com/c] E de novo: https://exemplo.com/a?b=1!'))
    .toEqual(['https://exemplo.com/a?b=1', 'https://exemplo.com/wiki/Rio_(cidade)', 'https://exemplo.com/wiki/Lagos_(cidade)', 'https://exemplo.com/c']);
});
