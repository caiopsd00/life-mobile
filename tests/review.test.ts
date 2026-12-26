import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { matchesAgendaSelection } from '../src/agenda/agendaSelection';
import { parseCalendarFile } from '../core/model/calendarImport';
import { agendaEntryFilter, projectAgenda } from '../src/agenda/agendaView';
import { freshEntry, newEventAlarm, nextOccurrence, occurrences, type Calendar, type Entry } from '../core/model';
import {
  agendaReviewFilter, alarmReviewQueue, resumeReviewQueue, reviewable, reviewFromPages, reviewKey, timelineReviewFilter, updateReviewQueue, withSeries,
} from '../src/review/review';

const zone = 'America/Sao_Paulo';
const now = DateTime.fromISO('2027-01-04T08:00', { zone });
const selection = { alarm: false, inPerson: false, unassigned: false };
const calendar: Calendar = { id: 'one', name: 'Agenda', color: '#cae211', mode: 'silent', visible: true };
const event = (id: string, startDay: string, data: Partial<Entry> = {}): Entry => ({
  ...freshEntry(id, calendar.id, startDay), title: id, zone, startDay, endDay: startDay, startTime: '09:00', endTime: '10:00', ...data,
});
const queueOf = async (entries: Entry[], calendars = [calendar], time: DateTime = now) =>
  (await reviewFromPages([withSeries(entries)], agendaReviewFilter(calendars, selection), time, new AbortController().signal))!;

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

it('ordena próximas ocorrências, sem incluir o histórico ou limitar ao período da agenda', async () => {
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
  const queue = await queueOf([upcoming, past, series, meeting, finished, running, allDay, expired, hidden, unassigned]);
  expect(queue.map(item => [item.entryId, item.at.toISODate()])).toEqual([
    ['all-day', '2027-01-04'], ['running', '2027-01-04'], ['series', '2027-01-06'], ['upcoming', '2027-02-14'], ['meeting', '2050-01-01'],
  ]);
  const afterRunning = now.plus({ hours: 2 });
  expect(await queueOf([running], [calendar], afterRunning)).toEqual([]);
});

it('deixa eventos antigos fora do cronograma e aplica a escolha da série às exceções presenciais', () => {
  const series = event('series', '2027-01-05', { includeInTimeline: true, icalSeries: true });
  const exception = event('exception', '2027-01-06', { icalParentId: series.id });
  const online = event('online', '2027-01-07', { icalParentId: series.id, attendance: 'online' });
  const excluded = event('excluded', '2027-01-08', { icalParentId: series.id, includeInTimeline: false });
  const old = event('old', '2027-01-09');
  const entries = [series, exception, online, excluded, old];
  const show = (timeline: boolean) => entries.filter(agendaEntryFilter(entries, [calendar], selection, '', timeline)).map(entry => entry.id);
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

it('revisa uma série importada uma vez e usa sua exceção movida para ordenar', async () => {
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
  const queue = await queueOf([exception, event('other', '2027-01-08'), parent], [calendar, imported.calendar]);
  expect(queue.map(item => [item.entryId, item.at.toISODate()])).toEqual([[parent.id, '2027-01-07'], ['other', '2027-01-08']]);
  expect(queue[0]).toMatchObject({ occurrenceEntryId: exception.id, occurrenceDay: '2027-01-07' });
});

it('retoma regras importadas em janelas sobrepostas e ao voltar, preservando fuso, datas excluídas e RDATE', async () => {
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
  const view = await projectAgenda(entries, [imported.calendar], selection, at(8), at(25), '', '#cae211');
  expect(view.filter(o => !o.entry.allDay).map(o => o.start.toUTC().toFormat('dd HH:mm'))).toEqual(['10 13:00', '15 13:00', '22 13:00']);
  expect(view.filter(o => o.entry.allDay).map(o => o.day)).toEqual(['2026-03-18']);
});

it('mantém os já revisados e o item aberto, tira os que saíram e não traz novos, nem a continuação de uma série já revisada', async () => {
  const old = await queueOf([
    event('done', '2027-01-05'), event('current', '2027-01-06'), event('removed', '2027-01-07'), event('next', '2027-01-08'),
  ]);
  const updated = await queueOf([event('new', '2027-01-04'), event('continuation', '2027-01-06'), event('next', '2027-01-09')]);
  const queue = updateReviewQueue(old, 1, updated, { continuation: 'done' });
  expect(queue.map(item => [item.id, item.at.toISODate()])).toEqual([['continuation', '2027-01-06'], ['current', '2027-01-06'], ['next', '2027-01-09']]);
});

it('continua a revisão deixada no meio pelo primeiro ainda não revisto, com o que mudou desde então', async () => {
  const left = await queueOf([event('a', '2027-01-05'), event('gone', '2027-01-06'), event('split', '2027-01-07'), event('open', '2027-01-08'), event('last', '2027-01-09')]);
  const origins = { rest: 'split', later: 'split' };
  const progress = { fields: [], seen: left.slice(0, 3).map(item => reviewKey(item, origins)), origins };
  const resumed = (queue: typeof left) => { const { items, index } = resumeReviewQueue(queue, progress); return [items.map(item => item.id), index]; };
  expect(resumed(left)).toEqual([['a', 'gone', 'split', 'open', 'last'], 3]);
  // The first moved past the rest, one was deleted, the split series now goes on in new ones, and one is new.
  const now = await queueOf([event('a', '2027-02-01'), event('rest', '2027-01-07'), event('later', '2027-01-20'), event('new', '2027-01-06'), event('last', '2027-01-09')]);
  expect(resumed(now)).toEqual([['a', 'rest', 'new', 'last'], 2]);
});

it('no Cronograma, revisa só o que a tela mostra com os status escolhidos, inclusive o que ficou atrasado', async () => {
  const shown = { includeInTimeline: true };
  const entries = [
    event('late', '2026-12-01', shown), event('done', '2027-01-05', { ...shown, status: 'done' }), event('outside', '2027-01-05'),
    event('online', '2027-01-05', { ...shown, attendance: 'online' }), event('hidden', '2027-01-05', { ...shown, calendarId: 'other' }),
    event('daily', '2026-12-30', { ...shown, frequency: 'daily', occurrenceStatuses: { '2027-01-04': 'done' } }),
  ];
  const queue = await reviewFromPages([withSeries(entries)], timelineReviewFilter(entries, [calendar], selection), now, new AbortController().signal, ['pending']);
  expect(queue!.map(item => [item.id, item.occurrenceDay])).toEqual([['late', '2026-12-01'], ['daily', '2027-01-05']]);
});

it('nos Despertadores, segue a lista: um item por despertador, a série uma vez, e só com campos que existem nele', () => {
  const alarms = [{ ...newEventAlarm('a'), alarmOffset: 30 }, { ...newEventAlarm('b'), alarmOffset: 0, text: 'Sair' }];
  const series = event('series', '2027-01-04', { mode: 'alarm', frequency: 'daily', alarms });
  const moved = event('moved', '2027-01-09', { mode: 'alarm', icalParentId: 'series', alarms });
  const standalone = event('clock', '2027-01-04', { kind: 'alarm', calendarId: null, startTime: '07:00', frequency: 'daily' });
  const queue = alarmReviewQueue([series, moved, standalone], now);
  expect(queue.map(item => [item.entryId, item.alarmId, item.title, item.when, item.occurrenceDay])).toEqual([
    ['clock', 'primary', 'clock', '07:00 · Todos os dias', '2027-01-05'],
    ['series', 'a', 'series', '08:30 · Hoje', '2027-01-04'], ['series', 'b', 'Sair', '09:00 · Hoje', '2027-01-04'],
  ]);
  expect(queue.filter(item => reviewable(item, ['repeat'])).map(item => item.entryId)).toEqual(['clock']);
  expect(queue.filter(item => reviewable(item, ['repeat', 'sound']))).toHaveLength(3);
});

it('recalcula a próxima data da revisão após o horário passar ou ao voltar de data', async () => {
  const daily = event('daily', '2027-01-04', { frequency: 'daily' });
  const orderAt = async (time: DateTime) => (await queueOf([daily], [calendar], time))[0].at.toISODate();
  expect(await orderAt(now)).toBe('2027-01-04');
  expect(await orderAt(now.plus({ hours: 3 }))).toBe('2027-01-05');
  expect(await orderAt(now)).toBe('2027-01-04');
});
