import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { agendaEntryFilter, type AgendaEntry } from '../src/agendaView';
import { parseCalendarFile } from '../src/calendarImport';
import { localGoogleEventSettings } from '../src/googleCalendar/projection';
import { eventStatus, freshEntry, occurrenceStatusKey, type Calendar, type Entry, type EventStatus } from '../src/model';
import { projectTimeline, timelineBoundaries, timelineOffset, timelineStart } from '../src/timelineView';

const zone = 'America/Sao_Paulo';
const date = (value: string) => DateTime.fromISO(value, { zone });
const calendar: Calendar = { id: 'work', name: 'Trabalho', color: '#60a5fa', mode: 'silent', visible: true };
const selection = { alarm: false, inPerson: false, unassigned: false };
const active: EventStatus[] = ['pending', 'inProgress'];
const entry = (id: string, day: string, fields: Partial<Entry> = {}): Entry => ({
  ...freshEntry(id, calendar.id, day), id, title: id, zone, startDay: day, endDay: day, startTime: '09:00', endTime: '10:00',
  attendance: 'inPerson', includeInTimeline: true, ...fields,
});
const wrap = (...entries: Entry[]): AgendaEntry[] => entries.map(item => ({ entry: item, calendar }));
const now = date('2028-04-20T13:00');

it('starts at the oldest open event, moves after completion, and stops at today', () => {
  const past = entry('past', '2028-04-09');
  const doing = entry('doing', '2028-04-14', { status: 'inProgress' });
  const future = entry('future', '2028-04-24');
  const finish = (item: Entry): Entry => ({ ...item, status: 'done' });
  expect(eventStatus(past)).toBe('pending');
  expect(timelineStart(wrap(future, doing, past), active, now).toISO()).toBe(date('2028-04-09T09:00').toISO());
  expect(timelineStart(wrap(future, finish(past), doing), active, now).toISODate()).toBe('2028-04-14');
  expect(timelineStart(wrap(future, finish(past), finish(doing)), active, now).toISO()).toBe(now.startOf('day').toISO());
  const range = timelineBoundaries(date('2028-04-09'), 'days');
  expect(projectTimeline(wrap(future, finish(past), doing), range, active, '#fff').map(item => item.entry.id)).toEqual(['doing', 'future']);
  expect(projectTimeline(wrap(future, finish(past), doing), range, ['done'], '#fff').map(item => item.entry.id)).toEqual(['past']);
});

it('only counts the in-person timeline events in the selected agendas', () => {
  const items = [
    entry('pending', '2028-04-09', { includeInTimeline: false }),
    entry('pending online', '2028-04-10', { attendance: 'online' }),
    entry('pending hidden', '2028-04-11', { calendarId: 'hidden' }),
    entry('pending visit', '2028-04-13'),
    entry('visit', '2028-04-12'),
  ];
  const include = agendaEntryFilter(items, [calendar, { ...calendar, id: 'hidden', visible: false }], selection, 'pending', true);
  const eligible = items.flatMap(item => include(item) ?? []);
  expect(eligible.map(item => item.entry.id)).toEqual(['pending visit']);
  expect(timelineStart(eligible, active, now).toISODate()).toBe('2028-04-13');
});

it('preserves status on Google sync and completes a single imported recurring occurrence', () => {
  const fixture = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-TIMEZONE:America/Sao_Paulo', 'BEGIN:VEVENT', 'UID:fixture',
    'SUMMARY:Visita', 'DTSTART:20280408T120000Z', 'DTEND:20280408T130000Z', 'RRULE:FREQ=DAILY;COUNT=4',
    'EXDATE:20280409T120000Z', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const [loaded] = parseCalendarFile('fixture.ics', new TextEncoder().encode(fixture))[0].groups[0];
  const range = timelineBoundaries(date('2028-04-08'), 'days');
  const first = projectTimeline(wrap(loaded), range, active, '#fff')[0];
  const statusKey = occurrenceStatusKey(first)!;
  const edited: Entry = { ...loaded, occurrenceStatuses: { [statusKey]: 'done' } };
  expect(localGoogleEventSettings(edited).occurrenceStatuses).toEqual(edited.occurrenceStatuses);
  expect(timelineStart(wrap(edited), active, now).toISODate()).toBe('2028-04-10');
  expect(projectTimeline(wrap(edited), range, ['done'], '#fff').map(item => item.day)).toEqual(['2028-04-08']);
  expect(timelineStart(wrap({ ...edited, status: 'done', occurrenceStatuses: { [statusKey]: 'inProgress' } }), active, now).toISODate()).toBe('2028-04-08');
});

it('places today at the left edge at every scale and aligns monthly boundaries', () => {
  const today = now.startOf('day');
  for (const scale of ['hours', 'days', 'months'] as const) {
    const range = timelineBoundaries(today, scale);
    expect(timelineOffset(today, range)).toBe(0);
    expect(timelineOffset(range[1], range)).toBe(1);
    expect(timelineOffset(range[range.length - 1], range)).toBe(range.length - 1);
  }
  expect(timelineBoundaries(today, 'months')[1].toISODate()).toBe('2028-05-01');
  const hour = timelineBoundaries(date('2028-04-09T09:30'), 'hours');
  expect(timelineOffset(date('2028-04-09T10:30'), hour)).toBe(1.5);
});
