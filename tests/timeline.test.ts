import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { agendaEntryFilter, type AgendaEntry } from '../src/agenda/agendaView';
import { parseCalendarFile } from '../core/model/calendarImport';
import { localGoogleEventSettings } from '../core/googleCalendar/update';
import {
  eventStatus, freshEntry, newEventAlarm, occurrenceStatusKey, timelineTitle, timelineTitleOptions, type Calendar, type Entry, type EventStatus,
} from '../core/model';
import {
  barScrollTarget, canGrow, offscreenSide, projectTimeline, timelineBoundaries, timelineInstantAt, timelineOffset, timelinePinchRow, timelinePinchZoom,
  timelineBar, timelineDragSnap, timelineNow, timelineShift, timelineStart, timelineZoom, timelineZoomAnchor, timelineZooms,
} from '../src/timeline/timelineView';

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

it('starts at the first open event, behind or ahead, and has no start of its own without one', async () => {
  const past = entry('past', '2028-04-09');
  const doing = entry('doing', '2028-04-14', { status: 'inProgress' });
  const future = entry('future', '2028-04-24');
  const finish = (item: Entry): Entry => ({ ...item, status: 'done' });
  expect(eventStatus(past)).toBe('pending');
  expect((await timelineStart(wrap(future, doing, past), active, now))?.toISO()).toBe(date('2028-04-09T09:00').toISO());
  expect((await timelineStart(wrap(future, finish(past), doing), active, now))?.toISODate()).toBe('2028-04-14');
  expect((await timelineStart(wrap(future, finish(past), finish(doing)), active, now))?.toISODate()).toBe('2028-04-24');
  expect(await timelineStart(wrap(finish(past)), active, now))?.toBeUndefined();
  const range = timelineBoundaries(date('2028-04-09'), 'days');
  expect((await projectTimeline(wrap(future, finish(past), doing), range, active, '#fff')).map(item => item.entry.id)).toEqual(['doing', 'future']);
  expect((await projectTimeline(wrap(future, finish(past), doing), range, ['done'], '#fff')).map(item => item.entry.id)).toEqual(['past']);
});

it('only counts the in-person timeline events in the selected agendas', async () => {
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
  expect((await timelineStart(eligible, active, now))?.toISODate()).toBe('2028-04-13');
});

it('preserves status on Google sync and completes a single imported recurring occurrence', async () => {
  const fixture = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-TIMEZONE:America/Sao_Paulo', 'BEGIN:VEVENT', 'UID:fixture',
    'SUMMARY:Visita', 'DTSTART:20280408T120000Z', 'DTEND:20280408T130000Z', 'RRULE:FREQ=DAILY;COUNT=4',
    'EXDATE:20280409T120000Z', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const [loaded] = parseCalendarFile('fixture.ics', new TextEncoder().encode(fixture))[0].groups[0];
  const range = timelineBoundaries(date('2028-04-08'), 'days');
  const [first] = await projectTimeline(wrap(loaded), range, active, '#fff');
  const statusKey = occurrenceStatusKey(first)!;
  const edited: Entry = { ...loaded, occurrenceStatuses: { [statusKey]: 'done' } };
  expect(localGoogleEventSettings(edited).occurrenceStatuses).toEqual(edited.occurrenceStatuses);
  expect((await timelineStart(wrap(edited), active, now))?.toISODate()).toBe('2028-04-10');
  expect((await projectTimeline(wrap(edited), range, ['done'], '#fff')).map(item => item.day)).toEqual(['2028-04-08']);
  expect((await timelineStart(wrap({ ...edited, status: 'done', occurrenceStatuses: { [statusKey]: 'inProgress' } }), active, now))?.toISODate()).toBe('2028-04-08');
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

it('abre na escala salva e muda escala e altura das linhas pela pinça', () => {
  // A escala do filtro antigo abre na largura do meio; um nível que não bate com a escala também.
  expect(timelineZoom({ scale: 'hours', statuses: active })).toEqual({ zoom: 7, rowHeight: 52 });
  expect(timelineZoom({ scale: 'days', statuses: active, zoom: 7, rowHeight: 400 })).toEqual({ zoom: 4, rowHeight: 104 });
  // Afastar os dedos aproxima (meses, dias, horas); juntar afasta, sem passar das pontas.
  expect(timelinePinchZoom(4, 100, 135)).toBe(5);
  expect(timelinePinchZoom(4, 100, 320)).toBe(8);
  expect(timelinePinchZoom(4, 300, 100)).toBe(0);
  expect(timelineZooms[timelinePinchZoom(4, 300, 100)].scale).toBe('months');
  expect(timelinePinchRow(52, 100, 150)).toBe(78);
  expect(timelinePinchRow(52, 200, 20)).toBe(36);
});

it('mantém sob os dedos o momento pinçado e segue rolando além das pontas', () => {
  const days = timelineBoundaries(date('2028-04-01'), 'days');
  const instant = timelineInstantAt(68 * 9.5, days, 68);
  expect(instant.toISO()).toBe(date('2028-04-10T12:00').toISO());
  // Em horas, o mesmo momento fica a 200 px da borda esquerda.
  const { position, scroll } = timelineZoomAnchor(instant, 200, 7, 400);
  const hours = timelineBoundaries(DateTime.fromMillis(position, { zone }), 'hours');
  expect(+timelineInstantAt(scroll + 200, hours, 72)).toBe(+instant);
  expect(timelineShift(1700, 2108, 400, 68, 'days')).toBe(15);
  expect(timelineShift(30, 2108, 400, 68, 'days')).toBe(-15);
  expect(timelineShift(800, 2108, 400, 68, 'days')).toBe(0);
  // Going ahead adds columns after the ones already there, up to a limit.
  expect(timelineBoundaries(date('2028-04-01'), 'days', 15).slice(0, days.length)).toEqual(days);
  expect(timelineBoundaries(date('2028-04-01'), 'days', 15).at(-1)!.toISODate()).toBe('2028-05-17');
  expect([canGrow('days', 0), canGrow('days', 31 * 4)]).toEqual([true, false]);
});

it('mostra no cronograma o título do evento ou o do despertador escolhido', () => {
  const alarms = [newEventAlarm('wake', { text: 'Sair de casa' }), newEventAlarm('silent')];
  const visit = entry('Consulta', '2028-04-20', { alarms, timelineTitle: 'wake' });
  expect(timelineTitleOptions(visit).map(option => option.label)).toEqual(['Do evento: Consulta', 'Despertador 1: Sair de casa']);
  expect(timelineTitle(visit)).toBe('Sair de casa');
  // Without the chosen alarm or its text, the event's title comes back.
  expect(timelineTitle({ ...visit, alarms: [newEventAlarm('wake')] })).toBe('Consulta');
  expect(timelineTitle({ ...visit, timelineTitle: undefined })).toBe('Consulta');
});

it('aponta para o lado em que a barra inteira ficou fora da tela', () => {
  // A bar from 500 to 600 on a 360-wide screen.
  expect(offscreenSide(500, 100, 0, 360)).toBe('right');
  expect(offscreenSide(500, 100, 140, 360)).toBe('right');
  expect(offscreenSide(500, 100, 141, 360)).toBeUndefined();
  expect(offscreenSide(500, 100, 599, 360)).toBeUndefined();
  expect(offscreenSide(500, 100, 600, 360)).toBe('left');
  // The arrow scrolls until the bar's start is near the left edge, never past the ends of the Timeline.
  expect(barScrollTarget(500, 2_000, 360)).toBe(484);
  expect(barScrollTarget(10, 2_000, 360)).toBe(0);
  expect(barScrollTarget(1_900, 2_000, 360)).toBe(1_640);
});

it('com o mesmo início, mostra primeiro o que termina antes, e arrasta por dia na escala de dias e de 15 em 15 min na de horas', async () => {
  const range = timelineBoundaries(date('2028-04-20T00:00'), 'days');
  const long = entry('longo', '2028-04-21', { endTime: '12:00' });
  const short = entry('curto', '2028-04-21', { endTime: '09:30' });
  const sameEnd = entry('a mesmo fim', '2028-04-21', { endTime: '12:00' });
  expect((await projectTimeline(wrap(long, short, sameEnd), range, active, '#fff')).map(item => item.entry.id)).toEqual(['curto', 'a mesmo fim', 'longo']);
  expect(timelineDragSnap('days', 44)!.snap(100)).toEqual({ days: 2, minutes: 0 });
  expect(timelineDragSnap('hours', 48)!.snap(-40)).toEqual({ days: 0, minutes: -45 });
  expect(timelineDragSnap('months', 72)).toBeUndefined();
});

it('desenha as barras e a linha de agora pelo horário, com um mínimo para o que é rápido', () => {
  const days = timelineBoundaries(DateTime.fromISO('2026-12-17T00:00', { zone }), 'days');
  const at = (text: string) => DateTime.fromISO(text, { zone });
  // From 14:00 on the 17th to 11:00 on the 18th, in columns of 68: the bar ends before the line of 17:00.
  const bar = timelineBar(at('2026-12-17T14:00'), at('2026-12-18T11:00'), days, 68);
  expect([bar.left, bar.width].map(value => Math.round(value * 100) / 100)).toEqual([39.67, 59.5]);
  expect(timelineNow(at('2026-12-18T17:00'), days, 68)).toBeCloseTo(68 + 68 * 17 / 24);
  expect(timelineBar(at('2026-12-19T19:00'), at('2026-12-19T20:00'), days, 68).width).toBe(16);
  expect(timelineNow(at('2026-12-16T23:00'), days, 68)).toBeUndefined();
});
