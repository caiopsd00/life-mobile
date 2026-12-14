import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { matchesAgendaSelection } from '../src/agendaSelection';
import { parseCalendarFile } from '../src/calendarImport';
import { projectAgenda } from '../src/agendaView';
import { freshEntry, nextOccurrence, occurrences, type Calendar, type Entry } from '../src/model';
import { buildReviewQueue, moveReview, updateReviewQueue } from '../src/review';

const zone = 'America/Sao_Paulo';
const now = DateTime.fromISO('2027-01-04T08:00', { zone });
const selection = { alarm: false, inPerson: false, unassigned: false };
const calendar: Calendar = { id: 'one', name: 'Agenda', color: '#cae211', mode: 'silent', visible: true };
const event = (id: string, startDay: string, data: Partial<Entry> = {}): Entry => ({
  ...freshEntry(id, calendar.id, startDay), title: id, zone, startDay, endDay: startDay, startTime: '09:00', endTime: '10:00', ...data,
});

it('combina seleções e só inclui um alarme avulso quando Despertadores avulsos está selecionado', () => {
  const regular = event('event', '2027-01-05', { includeInTimeline: true, attendance: 'online' });
  const alarm = event('alarm', '2027-01-05', { kind: 'alarm', calendarId: null, enabled: false });
  const hidden = { ...calendar, visible: false };
  expect(matchesAgendaSelection(regular, calendar, selection)).toBe(true);
  expect(matchesAgendaSelection(regular, hidden, { ...selection, inPerson: true })).toBe(false);
  expect(matchesAgendaSelection({ ...regular, attendance: 'inPerson' }, hidden, { ...selection, inPerson: true })).toBe(true);
  expect(matchesAgendaSelection(regular, hidden, { ...selection, alarm: true })).toBe(false);
  expect(matchesAgendaSelection({ ...regular, mode: 'alarm' }, hidden, { ...selection, alarm: true })).toBe(false);
  expect(matchesAgendaSelection(alarm, undefined, { ...selection, unassigned: true, inPerson: true })).toBe(false);
  expect(matchesAgendaSelection(alarm, undefined, { ...selection, alarm: true })).toBe(true);
});

it('ordena próximas ocorrências, sem incluir o histórico ou limitar ao período da agenda', () => {
  const upcoming = event('upcoming', '2027-02-14');
  const past = event('past', '2026-01-01');
  const series = event('series', '2020-01-01', { frequency: 'weekly', weekdays: [3] });
  const meeting = event('meeting', '2050-01-01');
  const finished = event('finished', '2027-01-04', { startTime: '07:00', endTime: '08:00' });
  const running = event('running', '2027-01-04', { startTime: '07:30' });
  const allDay = event('all-day', '2027-01-04', { allDay: true });
  const expired = event('expired', '2020-01-01', { frequency: 'weekly', until: '2027-01-03' });
  const hidden = event('hidden', '2027-01-05', { calendarId: 'other' });
  const unassigned = event('unassigned', '2027-01-04', { calendarId: null });
  const queue = buildReviewQueue([upcoming, past, series, meeting, finished, running, allDay, expired, hidden, unassigned], [calendar], selection, now);
  expect(queue.map(item => [item.entryId, item.at.toISODate()])).toEqual([
    ['all-day', '2027-01-04'], ['running', '2027-01-04'], ['series', '2027-01-06'], ['upcoming', '2027-02-14'], ['meeting', '2050-01-01'],
  ]);
  const afterRunning = now.plus({ hours: 2 });
  expect(buildReviewQueue([running], [calendar], selection, afterRunning)).toEqual([]);
});

it('deixa eventos antigos fora do cronograma e aplica a escolha da série às exceções presenciais', () => {
  const series = event('series', '2027-01-05', { includeInTimeline: true, icalSeries: true });
  const exception = event('exception', '2027-01-06', { icalParentId: series.id });
  const online = event('online', '2027-01-07', { icalParentId: series.id, attendance: 'online' });
  const excluded = event('excluded', '2027-01-08', { icalParentId: series.id, includeInTimeline: false });
  const old = event('old', '2027-01-09');
  const from = now.startOf('day');
  const to = from.plus({ days: 7 });
  const entries = [series, exception, online, excluded, old];
  const show = (timeline: boolean) => projectAgenda(entries, [calendar], selection, from, to, { timeline, query: '', color: '#cae211' }).map(o => o.entry.id);
  expect(show(false)).toEqual(['series', 'exception', 'online', 'excluded', 'old']);
  expect(show(true)).toEqual(['series', 'exception']);
});

it('encontra a próxima data de uma regra local esparsa, respeitando cancelamento e fim', () => {
  const leap = event('leap', '2024-02-29', { frequency: 'yearly', interval: 5, skipDay: '2044-02-29' });
  expect(nextOccurrence(leap, now)?.day).toBe('2064-02-29');
  expect(nextOccurrence({ ...leap, until: '2044-02-29' }, now)).toBeUndefined();
  const weekly = event('weekly', '2027-01-06', { frequency: 'weekly', interval: 2, weekdays: [1, 5] });
  const friday = nextOccurrence(weekly, now.plus({ days: 3 }));
  expect(friday?.day).toBe('2027-01-08');
  expect(nextOccurrence(weekly, now.plus({ days: 7 }))?.day).toBe('2027-01-18');
});

it('revisa uma série importada uma vez e usa sua exceção movida para ordenar', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:imported', 'SUMMARY:Série', 'DTSTART:20200101T120000Z', 'DTEND:20200101T130000Z',
    'RRULE:FREQ=YEARLY;INTERVAL=10', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:imported', 'RECURRENCE-ID:20300101T120000Z', 'SUMMARY:Exceção',
    'DTSTART:20270107T120000Z', 'DTEND:20270107T130000Z', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const [imported] = parseCalendarFile('review.ics', new TextEncoder().encode(ics));
  const [parent, exception] = imported.groups[0];
  expect(nextOccurrence(parent, now)?.start.toISODate()).toBe('2040-01-01');
  const queue = buildReviewQueue([exception, event('other', '2027-01-08'), parent], [calendar, imported.calendar], selection, now);
  expect(queue.map(item => [item.entryId, item.at.toISODate()])).toEqual([[parent.id, '2027-01-07'], ['other', '2027-01-08']]);
  expect(queue[0]).toMatchObject({ occurrenceEntryId: exception.id, occurrenceDay: '2027-01-07' });
});

it('mantém o número percorrido ao voltar, sem contar o mesmo evento duas vezes', () => {
  const start = { index: 0, passed: 0 };
  expect(moveReview(start, 2, -1)).toEqual(start);
  const second = moveReview(start, 2, 1);
  expect(second).toEqual({ index: 1, passed: 1 });
  const back = moveReview(second, 2, -1);
  expect(back).toEqual({ index: 0, passed: 1 });
  expect(moveReview(back, 2, 1)).toEqual(second);
  expect(moveReview(second, 2, 1)).toEqual({ index: 2, passed: 2 });
});

it('retoma regras importadas em janelas sobrepostas e ao voltar, preservando fuso, datas excluídas e RDATE', () => {
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:cached', 'SUMMARY:Série', 'DTSTART;TZID=America/New_York:20260301T090000', 'DTEND;TZID=America/New_York:20260301T100000',
    'RRULE:FREQ=WEEKLY;COUNT=8', 'EXDATE;TZID=America/New_York:20260308T090000',
    'RDATE;TZID=America/New_York:20260310T090000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:all-day', 'SUMMARY:Série de dia inteiro', 'DTSTART;VALUE=DATE:20260304', 'DTEND;VALUE=DATE:20260306',
    'RRULE:FREQ=WEEKLY;COUNT=6', 'EXDATE;VALUE=DATE:20260311', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const [imported] = parseCalendarFile('cached.ics', new TextEncoder().encode(ics));
  const entries = imported.groups.flat();
  const at = (day: number) => DateTime.fromObject({ year: 2026, month: 3, day }, { zone });
  for (const [from, to] of [[8, 11], [8, 25], [12, 18], [2, 18], [15, 28], [8, 11]]) {
    for (const entry of entries) {
      const read = (value: Entry) => occurrences(value, at(from), at(to)).map(o => [+o.start, +o.end]);
      expect(read(entry)).toEqual(read({ ...entry }));
      expect(nextOccurrence(entry, at(to))?.start.toMillis()).toBe(nextOccurrence({ ...entry }, at(to))?.start.toMillis());
    }
  }
  const view = projectAgenda(entries, [imported.calendar], selection, at(8), at(25), { query: '', color: '#cae211' });
  expect(view.filter(o => !o.entry.allDay).map(o => o.start.toUTC().toFormat('dd HH:mm'))).toEqual(['10 13:00', '15 13:00', '22 13:00']);
  expect(view.filter(o => o.entry.allDay).map(o => o.day)).toEqual(['2026-03-18']);
});

it('atualiza a fila em andamento sem descartar o evento aberto ou contar os novos como percorridos', () => {
  const old = buildReviewQueue([
    event('done', '2027-01-05'), event('current', '2027-01-06'), event('removed', '2027-01-07'),
  ], [calendar], selection, now);
  const updated = buildReviewQueue([
    event('new', '2027-01-04'), event('current', '2027-01-08'), event('last', '2027-01-09'),
  ], [calendar], selection, now);
  const queue = updateReviewQueue(old, { index: 1, passed: 1 }, updated);
  expect(queue.items.map(item => item.entryId)).toEqual(['done', 'current', 'new', 'last']);
  expect(queue.items[1].at.toISODate()).toBe('2027-01-08');
  expect(queue).toMatchObject({ index: 1, passed: 1 });
});

it('recalcula a próxima data da revisão após o horário passar ou ao voltar de data', () => {
  const daily = event('daily', '2027-01-04', { frequency: 'daily' });
  const orderAt = (time: DateTime) => buildReviewQueue([daily], [calendar], selection, time)[0].at.toISODate();
  expect(orderAt(now)).toBe('2027-01-04');
  expect(orderAt(now.plus({ hours: 3 }))).toBe('2027-01-05');
  expect(orderAt(now)).toBe('2027-01-04');
});
