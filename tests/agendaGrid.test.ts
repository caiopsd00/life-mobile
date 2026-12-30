import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import {
  agendaBufferDays, agendaCanvasDays, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaPinchDays, agendaPinchOffset,
  agendaPinchStep, agendaPinchTop, agendaRecentering, agendaSnapOffset, agendaStartOffset, agendaVisibleDays,
} from '../src/agenda/agendaScroll';
import { agendaCardBounds, agendaDisplayItems, currentMinute, dayBars, endsOnItsDay, leastPull, minuteInDay, presentCalendarGrid, pulledEnd, pulledHours, spansDays } from '../src/agenda/agendaLayout';
import { agendaSteps, agendaViewSettings } from '../core/settings/displaySettings';
import { blendColor, readableText } from '../src/agenda/cardColors';
import { type AgendaListDays, agendaListReader, agendaListSections, agendaListWindow } from '../src/agenda/agendaSchedule';
import { agendaMonthCounts, createAgendaDayCache, dayOnReturn, projectAgenda } from '../src/agenda/agendaView';
import { matchesAlarmSelection } from '../src/agenda/agendaSelection';
import { dayKey, freshEntry, type Calendar } from '../core/model';
import { followMouse } from '../src/shared/pointer';
import { alertJobs } from './support/alerts';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
afterEach(() => vi.unstubAllGlobals());

it('puts appointments that start together side by side', () => {
  const items = [{ id: 'a', start: 0, end: 60 }, { id: 'b', start: 10, end: 40 }];
  const { cards, piles } = presentCalendarGrid(items, 240);
  expect(piles).toEqual([]);
  expect(cards.map(card => [card.item.id, card.left, card.width])).toEqual([['a', 0, 120], ['b', 120, 120]]);
});

it('draws a later appointment over a long one, indented, so both titles stay readable', () => {
  const allMorning = { id: 'long', start: 0, end: 260 };
  const first = { id: 'early', start: 90, end: 130 };
  const last = { id: 'late', start: 180, end: 240 };
  const { cards, piles } = presentCalendarGrid([allMorning, first, last], 104, { indent: 14 });
  expect(piles).toEqual([]);
  expect(cards.map(card => [card.item.id, card.left, card.width])).toEqual([['long', 0, 104], ['early', 14, 90], ['late', 14, 90]]);
});

it('keeps each card of a crowded group readable and opens the rest from a button', () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ i, start: 0, end: 45 }));
  const { cards, piles } = presentCalendarGrid(items, 104);
  expect(cards).toHaveLength(2);
  expect(cards.every(card => card.width >= 30 && card.left + card.width <= 104)).toBe(true);
  expect(piles).toHaveLength(1);
  expect(piles[0].hidden).toBe(4);
  expect(piles[0].items.map(item => item.i)).toEqual(items.map(item => item.i));
});

it('softens event colors and picks readable text', () => {
  expect(blendColor('#ffffff', '#000000', 0.5)).toBe('#808080');
  expect(readableText('#cae211')).toBe('#000000');
  expect(readableText('#1e3a8a')).toBe('#ffffff');
});

it('lets consecutive appointments touch without overlapping at any scale', () => {
  const day = DateTime.fromISO('2026-12-08', { zone: 'America/Sao_Paulo' });
  const daily = { start: day.plus({ hours: 11 }), end: day.plus({ hours: 11, minutes: 30 }) };
  const focus = { start: daily.end, end: day.plus({ hours: 12, minutes: 30 }) };
  for (const step of agendaSteps) {
    const hourHeight = agendaHourHeight[step];
    const first = agendaCardBounds(daily, day, hourHeight);
    const next = agendaCardBounds(focus, day, hourHeight);
    expect(first.end).toBe(next.start);
    expect(first.end - first.start).toBe(hourHeight / 2);
    const { cards, piles } = presentCalendarGrid([first, next], 104);
    expect(cards.map(card => [card.left, card.width])).toEqual([[0, 104], [0, 104]]);
    expect(piles).toEqual([]);
  }
});

it('não divide a largura com um compromisso curto que só parece encostar por causa da altura mínima', () => {
  // Focus 11:30–13:00, Vet 12:45–13:00 drawn over it, lunch 13:00–14:00 right after: lunch keeps the whole width.
  const hour = 72;
  const focus = { start: 11.5 * hour, end: 13 * hour };
  const vet = { start: 12.75 * hour, end: 13 * hour };
  const lunch = { start: 13 * hour, end: 14 * hour };
  const shown = agendaDisplayItems([focus, vet, lunch], 24 * hour, 26, 2);
  expect(shown.find(item => item.actual.start === vet.start)!.end).toBeGreaterThan(lunch.start);
  const { cards } = presentCalendarGrid(shown, 227, { nearStart: 36 });
  expect(cards.find(card => card.item.actual.start === lunch.start)).toMatchObject({ left: 0, width: 227 });
});

it('reserves a line for short appointments without changing their time or clipping them at midnight', () => {
  const day = DateTime.fromISO('2026-12-08', { zone: 'America/Sao_Paulo' });
  const short = { start: day.plus({ hours: 23, minutes: 58 }), end: day.plus({ hours: 23, minutes: 59 }) };
  const previous = { start: day.plus({ hours: 22 }), end: short.start };
  for (const step of agendaSteps) {
    const scale = agendaHourHeight[step];
    const dayHeight = scale * 24;
    const real = agendaCardBounds(short, day, scale);
    const [visible] = agendaDisplayItems([real], dayHeight, 18, 2);
    expect(real.end - real.start).toBeCloseTo(scale / 60);
    expect(visible.end).toBe(dayHeight);
    expect(visible.end - visible.start - 2).toBe(18);
    const overlapping = agendaDisplayItems([agendaCardBounds(previous, day, scale), real], dayHeight, 18, 2);
    const laid = presentCalendarGrid(overlapping, 104);
    expect(laid.piles).toEqual([]);
    expect(laid.cards.map(card => ({ start: card.item.start, end: card.item.end }))).toEqual(overlapping.map(({ start, end }) => ({ start, end })));

    const twoAdjacent = agendaDisplayItems([{ start: 30, end: 33 }, { start: 33, end: 65 }], dayHeight, 18, 2);
    expect(twoAdjacent[0].end).toBe(twoAdjacent[1].start);
    expect(presentCalendarGrid(twoAdjacent, 104).piles).toEqual([]);
  }
});

it('keeps real overlaps within a minute at the coarsest scale', () => {
  const day = DateTime.fromISO('2026-12-08', { zone: 'America/Sao_Paulo' });
  const first = { start: day.plus({ hours: 11 }), end: day.plus({ hours: 11, minutes: 30, seconds: 15 }) };
  const next = { start: day.plus({ hours: 11, minutes: 30 }), end: day.plus({ hours: 12 }) };
  const cards = [first, next].map(item => agendaCardBounds(item, day, agendaHourHeight[360]));
  // The overlap is real, so the two cards never cover each other completely.
  const laid = presentCalendarGrid(cards, 104).cards;
  expect(laid).toHaveLength(2);
  expect(laid[1].left).toBeGreaterThan(laid[0].left);
});

it('locates the current-time marker only in the current local date column', () => {
  const now = DateTime.fromISO('2028-04-05T02:20:00Z', { setZone: true });
  const day = DateTime.fromISO('2028-04-04', { zone: 'America/Sao_Paulo' });
  expect(currentMinute(now, day)).toBe(23 * 60 + 20);
  expect(currentMinute(now, day.plus({ days: 1 }))).toBeUndefined();
  expect(minuteInDay(now, day)).toBe(23 * 60 + 20);
  expect(minuteInDay(now, day.minus({ days: 1 }))).toBe(1440);
});

it('filters only the displayed alarm list and keeps hidden calendars scheduled', () => {
  const calendar: Calendar = { id: 'hidden', name: 'Oculta', color: '#eee', mode: 'alarm', visible: false };
  const hidden = { ...freshEntry('linked', calendar.id, '2028-04-05'), title: 'Vinculado' };
  const standalone = freshEntry('standalone', null, '2028-04-05', 'alarm');
  expect(matchesAlarmSelection(hidden, calendar, true, true)).toBe(false);
  expect(matchesAlarmSelection(hidden, { ...calendar, visible: true }, true, false)).toBe(true);
  expect(matchesAlarmSelection(standalone, undefined, true, true)).toBe(true);
  expect(matchesAlarmSelection(standalone, undefined, true, false)).toBe(false);
  const now = DateTime.fromISO('2028-04-04T00:00:00Z', { setZone: true });
  expect(alertJobs([hidden], [calendar], now).some(job => job.mode === 'alarm')).toBe(true);
});

it('scrolls across days without a week boundary and keeps the same dates when recentering', () => {
  const column = 104;
  const viewport = 350;
  const start = agendaCenterDay * column;
  expect(agendaDayRange(start, viewport, column)).toEqual({ first: agendaCenterDay, end: agendaCenterDay + 4 });
  expect(agendaDayRange(start + 7 * column + 38, viewport, column)).toEqual({ first: agendaCenterDay + 7, end: agendaCenterDay + 11 });
  expect(agendaRecentering(start + 200 * column, viewport, column)).toBeUndefined();
  for (const x of [150, (agendaCanvasDays - 5) * column + 31]) {
    const recenter = agendaRecentering(x, viewport, column)!;
    const before = agendaDayRange(x, viewport, column);
    const after = agendaDayRange(recenter.offset, viewport, column);
    expect(after.first + recenter.shift).toBe(before.first);
    expect(after.end + recenter.shift).toBe(before.end);
    expect((x % column + column) % column).toBe((recenter.offset % column + column) % column);
  }
});

it('reuses nearby dates without eagerly projecting the entire agenda and evicts distant blocks', async () => {
  const calendar: Calendar = { id: 'visible', name: 'Visível', color: '#eee', mode: 'silent', visible: true };
  const date = DateTime.fromISO('2026-12-20', { zone: 'America/Sao_Paulo' });
  const entry = { ...freshEntry('daily', calendar.id, '2026-12-01'), startDay: '2026-12-01', endDay: '2026-12-01',
    startTime: '11:00', endTime: '12:00', zone: 'America/Sao_Paulo', title: 'Daily', frequency: 'daily' } as const;
  const selection = { inPerson: false, alarm: false, unassigned: true };
  let reads = 0;
  const cache = createAgendaDayCache(async (from, to) => {
    reads++;
    return projectAgenda([entry], [calendar], selection, from, to, 'Daily', '#fff');
  });
  expect(cache.peek(date)).toBeUndefined();
  await Promise.all([cache.read(date, 1), cache.read(date, 1)]);
  const first = cache.peek(date);
  expect(first?.map(item => item.day)).toEqual(['2026-12-20']);
  await cache.read(date, 1);
  expect(reads).toBe(1);
  expect(cache.peek(date)).toBe(first);
  const refresh = cache.read(date, 2);
  expect(cache.peek(date)).toBe(first);
  await refresh;
  expect(reads).toBe(2);
  const next = date.plus({ days: 1 });
  await cache.read(next, 2);
  expect(cache.peek(next)).toEqual(await projectAgenda([entry], [calendar], selection, next, next.plus({ days: 1 }), 'Daily', '#fff'));
  expect(agendaBufferDays).toBe(10);
  const buffered = Array.from({ length: 7 + agendaBufferDays * 2 }, (_, i) => date.plus({ days: i - agendaBufferDays }));
  for (const day of buffered) await cache.read(day, 2);
  expect(buffered.every(day => cache.peek(day) !== undefined)).toBe(true);
  for (let i = 1; i < 12; i++) await cache.read(date.plus({ days: i * 5 }), 2);
  expect(cache.peek(date)).toBeUndefined();
  await cache.read(date, 2);
  expect(cache.peek(date)).toEqual(first);
});

it('centraliza a data escolhida com dias inteiros em volta, em qualquer quantidade de dias', () => {
  const viewport = 336;
  for (const [days, before] of [[1, 0], [3, 1], [4, 1], [7, 3]]) {
    const column = viewport / days;
    const offset = agendaStartOffset(viewport, column, true);
    expect(offset / column).toBeCloseTo(agendaCenterDay - before);
    expect(agendaFocusedDay(offset, viewport, column, true)).toBe(agendaCenterDay);
    expect(agendaStartOffset(viewport, column, false)).toBe(agendaCenterDay * column);
  }
});

it('para sempre em dias inteiros e arredonda a pinça lateral para o dia mais próximo', () => {
  const column = 112;
  expect(agendaSnapOffset(column * 10.4, column)).toBe(column * 10);
  expect(agendaSnapOffset(column * 10.6, column)).toBe(column * 11);
  // Three days and a half become four; three and a bit stay three.
  expect(agendaPinchDays(3, 210, 180, 7)).toBe(4);
  expect(agendaPinchDays(3, 204, 180, 7)).toBe(3);
  expect(agendaPinchDays(3, 100, 1000, 7)).toBe(1);
  expect(agendaPinchDays(3, 1000, 60, 7)).toBe(7);
  expect(agendaVisibleDays(7, 250)).toBe(6);
  // The day under the fingers stays under them, and the new columns start on a whole day.
  const nextColumn = column * 3 / 4;
  const offset = agendaPinchOffset(column * 10, column, nextColumn, 4, column * 1.5);
  expect(Number.isInteger(Math.round(offset / nextColumn * 1e6) / 1e6)).toBe(true);
  expect(Math.floor((offset + column * 1.5) / nextColumn)).toBe(11);
  // Stopped a fraction of a pixel before the day it shows, it keeps that day.
  expect(agendaPinchOffset(column * 10 - 0.4, column, nextColumn, 4, 0)).toBe(nextColumn * 10);
});

it('muda o intervalo da grade com a pinça vertical e mantém a hora sob os dedos', () => {
  expect(agendaPinchStep(30, 200, 100)).toBe(120);
  expect(agendaPinchStep(360, 100, 400)).toBe(30);
  expect(agendaPinchStep(60, 150, 150)).toBe(60);
  expect(agendaPinchTop(300, 96, 48, 100)).toBe(100);
  expect(agendaPinchTop(10, 24, 96, 0)).toBe(40);
});

it('leva as visualizações salvas para a grade com dias ou para a lista', () => {
  expect(agendaViewSettings({ mode: 'week', step: 60 } as never)).toEqual({ view: 'grid', days: 7, step: 60 });
  expect(agendaViewSettings({ mode: 'day', step: 45 } as never)).toEqual({ view: 'grid', days: 1, step: 30 });
  expect(agendaViewSettings({ mode: 'month', step: 120 } as never)).toEqual({ view: 'grid', days: 3, step: 120 });
  expect(agendaViewSettings({ mode: 'list', step: 30 } as never)).toEqual({ view: 'list', days: 3, step: 30 });
  expect(agendaViewSettings({ view: 'grid', days: 9, step: 30 })).toEqual({ view: 'grid', days: 3, step: 30 });
  expect(agendaViewSettings({ view: 'list', days: 5, step: 240 })).toEqual({ view: 'list', days: 5, step: 240 });
});

it('lista por dia: o de vários dias em cada um, o dia inteiro primeiro e cada ocorrência uma vez', () => {
  const zone = 'America/Sao_Paulo';
  const at = (text: string) => DateTime.fromISO(text, { zone });
  const item = (key: string, title: string, start: string, end: string, allDay = false) => ({ key, day: start.slice(0, 10), color: '#000',
    start: at(start), end: at(end), entry: { title, allDay, completed: [] } }) as never;
  const trip = item('trip', 'Férias', '2026-12-26T00:00', '2026-12-29T00:00', true);
  const late = item('late', 'Jantar', '2026-12-27T20:00', '2026-12-27T21:00');
  const early = item('early', 'Café', '2026-12-27T08:00', '2026-12-27T09:00');
  const night = item('night', 'Plantão', '2026-12-28T22:00', '2026-12-29T06:00');
  const sections = agendaListSections([late, trip, early, night, late], at('2026-12-27T00:00'), at('2027-01-01T00:00'));
  expect(sections.map(section => [section.day, section.data.map(row => row.item.entry.title)])).toEqual([
    ['2026-12-27', ['Férias', 'Café', 'Jantar']],
    ['2026-12-28', ['Férias', 'Plantão']],
    ['2026-12-29', ['Plantão']],
  ]);
  // One without a real end, as some calendars give it, only goes through the days listed.
  const [endless, always] = [item('endless', 'Contrato', '2020-01-01T00:00', '9999-12-31T00:00', true), item('always', 'Aberto', '2020-01-01T08:00', '9999-12-31T09:00')];
  const listed = (from: string, to: string) => agendaListSections([endless, always], at(from), at(to)).map(section => [section.day, section.data.map(row => row.item.entry.title)]);
  const both = ['Contrato', 'Aberto'];
  expect(listed('2026-12-27T00:00', '2026-12-29T00:00')).toEqual([['2026-12-27', both], ['2026-12-28', both]]);
  // Another page is not left with the days of the first one, and it starts where the commitment does.
  expect(listed('2019-12-30T00:00', '2020-01-03T00:00')).toEqual([['2020-01-01', both], ['2020-01-02', both]]);
});

it('desenha na lista só os dias perto do que está no topo e diz quanto há para cada lado', () => {
  const heights = [500, 500, 100, 900, 300, 300, 300];
  expect(agendaListWindow(heights, 3, 500)).toEqual({ first: 1, last: 5, above: 1100, below: 900 });
  // Ao abrir, com o dia no começo da lista, não há passado acima dele.
  expect(agendaListWindow(heights, 0, 500)).toEqual({ first: 0, last: 1, above: 0, below: 2400 });
});

it('relê a lista toda quando algo muda no meio de uma página, sem perder dias, e tenta de novo o lado que falhou', async () => {
  const first = DateTime.fromISO('2026-12-24', { zone: 'America/Sao_Paulo' });
  const starts = [-60, 0, 60, 120].map(days => first.plus({ days }));
  let shown!: AgendaListDays;
  let failing = false;
  const asked: string[] = [];
  // Each version of the agenda has one commitment at the start of each page.
  const reading = (version: string, found = starts) => async (from: DateTime, to: DateTime) => {
    asked.push(`${version} ${dayKey(from)} ${dayKey(to)}`);
    if (failing) throw new Error('banco ocupado');
    return found.filter(start => start >= from && start < to).map(start => ({ key: `${dayKey(start)} ${version}`, start })) as never;
  };
  const settled = async () => { await new Promise(resolve => setTimeout(resolve)); return asked.splice(0); };
  const show = (days: AgendaListDays) => { shown = days; };
  const reader = agendaListReader(first);
  reader.follow(reading('antes'), show);
  expect(await settled()).toEqual(['antes 2026-12-24 2027-02-22']);
  reader.more('future');
  reader.follow(reading('depois'), show);
  expect(await settled()).toEqual(['antes 2027-02-22 2027-04-23', 'depois 2026-12-24 2027-04-23']);
  expect(shown.items.map(item => item.key)).toEqual(['2026-12-24 depois', '2027-02-22 depois']);

  failing = true;
  reader.more('past');
  await settled();
  expect(shown).toMatchObject({ error: 'Não consegui carregar estes dias.', loading: undefined });
  failing = false;
  reader.retry();
  expect(await settled()).toEqual(['depois 2026-10-25 2026-12-24']);
  expect(shown.items).toHaveLength(3);
  expect(shown.error).toBeUndefined();

  // A search left in the middle does not go on through the empty months.
  reader.follow(reading('busca', []), show);
  await settled();
  reader.more('future');
  reader.follow();
  expect(await settled()).toEqual(['busca 2027-04-23 2027-06-22']);
});

it('com muitos dias listados, relê primeiro os que estão à vista, e o excluído some deles antes de o resto chegar', async () => {
  const first = DateTime.fromISO('2026-12-24', { zone: 'America/Sao_Paulo' });
  const asked: string[] = [];
  const seen: string[][] = [];
  // One commitment every 30 days; what each version of the agenda no longer has was deleted.
  const reading = (version: string, deleted: number[] = [], meanwhile = () => {}) => async (from: DateTime, to: DateTime) => {
    asked.push(`${version} ${dayKey(from)} ${dayKey(to)}`);
    meanwhile();
    return Array.from({ length: 8 }, (_, index) => ({ key: `${index} ${version}`, index, start: first.plus({ days: index * 30 }), end: first.plus({ days: index * 30, hours: 1 }) }))
      .filter(({ index, start, end }) => !deleted.includes(index) && start < to && end > from) as never;
  };
  const settled = async () => { await new Promise(resolve => setTimeout(resolve)); return asked.splice(0); };
  const show = (days: AgendaListDays) => { const keys = days.items.map(item => item.key).sort(); if (keys.join() !== seen.at(-1)?.join()) seen.push(keys); };
  const reader = agendaListReader(first);
  reader.follow(reading('antes'), show);
  for (let page = 0; page < 3; page++) { await settled(); reader.more('future'); }
  await settled();
  const listed = seen.length;
  reader.near('2027-04-20', '2027-04-23');
  reader.follow(reading('depois', [4]), show);
  expect(await settled()).toEqual(['depois 2027-03-21 2027-05-23', 'depois 2026-12-24 2027-08-21']);
  expect(seen.slice(listed)).toEqual([['0 antes', '1 antes', '2 antes', '3 depois', '5 antes', '6 antes', '7 antes'], ['0', '1', '2', '3', '5', '6', '7'].map(index => `${index} depois`)]);

  // Changed again between the two, it starts over with what is there now.
  reader.near('2026-12-24', '2026-12-24');
  let changed = false;
  reader.follow(reading('outra', [4], () => { if (!changed) { changed = true; reader.follow(reading('última', [0, 4]), show); } }), show);
  expect(await settled()).toEqual(['outra 2026-12-24 2027-01-23', 'última 2026-12-24 2027-01-23', 'última 2026-12-24 2027-08-21']);
  expect(seen.at(-1)).toEqual(['1', '2', '3', '5', '6', '7'].map(index => `${index} última`));

  // With little to list, the screen takes months: all of them are read first, or everything at once when little is left out.
  reader.near('2026-12-24', '2027-02-22');
  reader.follow(reading('meses'), show);
  expect(await settled()).toEqual(['meses 2026-12-24 2027-03-24', 'meses 2026-12-24 2027-08-21']);
  reader.near('2026-12-24', '2027-05-23');
  reader.follow(reading('tudo'), show);
  expect(await settled()).toEqual(['tudo 2026-12-24 2027-08-21']);
});

it('a Agenda deixada em hoje segue para o dia novo, e outro dia escolhido fica', () => {
  expect(dayOnReturn('2026-12-23', '2026-12-23', '2026-12-24')).toBe('2026-12-24');
  expect(dayOnReturn('2026-12-20', '2026-12-23', '2026-12-24')).toBe('2026-12-20');
});

it('counts only the projected agenda occurrences that overlap each date in the picked month', async () => {
  const month = DateTime.fromISO('2028-04-01', { zone: 'America/Sao_Paulo' });
  const calendar: Calendar = { id: 'calendar', name: 'Visível', color: '#eee', mode: 'silent', visible: true };
  const hidden = { ...calendar, id: 'hidden', visible: false };
  const timed = { ...freshEntry('daily', calendar.id, '2028-04-01'), title: 'Daily', zone: 'America/Sao_Paulo',
    startDay: '2028-04-01', endDay: '2028-04-01', startTime: '11:00', endTime: '12:00', frequency: 'daily' as const, until: '2028-04-03' };
  const span = { ...timed, id: 'span', frequency: 'none' as const, startDay: '2028-03-31', endDay: '2028-04-02', endTime: '00:00' };
  const selection = { alarm: false, inPerson: false, unassigned: true };
  const items = await projectAgenda([timed, span, { ...timed, id: 'hidden', calendarId: hidden.id }], [calendar, hidden], selection,
    month, month.plus({ months: 1 }), '', '#fff');
  expect([...agendaMonthCounts(items, month)]).toEqual([['2028-04-01', 2], ['2028-04-02', 1], ['2028-04-03', 1]]);
});

it('desenha o compromisso de vários dias como uma barra só, na mesma linha, e para antes do dia em que a linha vira +N', () => {
  const at = (day: number, hour = 0) => DateTime.fromObject({ year: 2026, month: 12, day, hour });
  const event = (key: string, start: DateTime, end: DateTime) => ({ key, start, end, entry: { allDay: false } });
  const trip = event('viagem', at(24), at(27));
  const visit = event('visita', at(24), at(26));
  const single = event('um dia', at(25), at(26));
  const columns = [24, 25, 26].map(day => ({ index: day, items: [single, visit, trip].filter(item => +item.start < +at(day + 1) && +item.end > +at(day)) }));
  const { bars, hidden } = dayBars(columns, 2);
  expect(bars.map(({ item, first, last, row }) => [item.key, first, last, row])).toEqual([['viagem', 24, 26, 0], ['visita', 24, 24, 1]]);
  expect([...hidden]).toEqual([[25, 2]]);
  // Como no Google Agenda, só o que dura 24 horas ou mais sai da grade de horas.
  expect([spansDays(event('foco', at(24, 16), at(25, 8))), spansDays(event('férias', at(24, 16), at(25, 16)))]).toEqual([false, true]);
});

it('a borda de baixo leva só o fim, de 15 em 15 minutos, com pelo menos 15 de duração e até a meia-noite', () => {
  const at = (time: string, day = '2035-03-05') => DateTime.fromISO(`${day}T${time}`);
  const pull = (start: string, end: string, hours: number) => pulledEnd({ start: at(start), end: at(end) }, hours * 48, 48);
  expect([pull('10:00', '11:00', 0.8), pull('10:00', '11:00', -0.3), pull('10:00', '11:00', 0.1)]).toEqual([45, -15, 0]);
  expect([pull('10:00', '11:00', -5), pull('10:00', '10:50', -5), pull('10:00', '10:05', -5)]).toEqual([-45, -30, 0]);
  expect([pull('22:00', '23:00', 5), pull('22:00', '23:50', 5)]).toEqual([60, 0]);
  expect([at('00:00', '2035-03-06'), at('00:30', '2035-03-06')].map(end => endsOnItsDay({ start: at('22:00'), end }))).toEqual([true, false]);
});

it('arrastar no vazio, para baixo ou para cima, dá começo e fim, com pelo menos 15 minutos e dentro do dia', () => {
  const pull = (from: number, to: number) => { const { start, minutes } = pulledHours(from * 48, to * 48, 48); return [start / 60, minutes]; };
  expect([pull(10.1, 11.45), pull(10.1, 10.2), pull(11.1, 9.55)]).toEqual([[10, 90], [10, 15], [9.5, 105]]);
  expect([pull(23.9, 30), pull(1, -4)]).toEqual([[23.75, 15], [0, 75]]);
});

it('o mouse que escorrega num clique no vazio, mesmo só de lado, ainda é um clique', () => {
  const listeners = new Map<string, (event: object) => void>();
  vi.stubGlobal('addEventListener', (kind: string, listener: (event: object) => void) => listeners.set(kind, listener));
  vi.stubGlobal('removeEventListener', () => undefined);
  const chosen = (x: number, y: number, hourHeight = 66) => {
    const seen: string[] = [];
    followMouse({ clientY: 300 }, leastPull(hourHeight), () => seen.push('arrasta'), at => seen.push(`solta ${at?.y}`));
    const event = { button: 0, buttons: 1, clientX: 100 + x, clientY: 300 + y };
    listeners.get('mousemove')!(event);
    listeners.get('mouseup')!(event);
    return seen;
  };
  expect([chosen(40, 0), chosen(5, 6), chosen(0, -7), chosen(0, 7, 24)]).toEqual([[], [], [], []]);
  expect([chosen(0, 9), chosen(30, -9)]).toEqual([['arrasta', 'solta 309'], ['arrasta', 'solta 291']]);
});
