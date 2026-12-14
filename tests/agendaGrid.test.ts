import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { agendaBufferDays, agendaCardBounds, agendaDisplayItems, agendaCanvasDays, agendaCenterDay, agendaDayRange, agendaFocusedDay, agendaHourHeight, agendaRecentering, agendaStartOffset, agendaSteps, blendColor, currentMinute, minuteInDay, presentCalendarGrid, readableText } from '../src/agendaLayout';
import { agendaMonthCounts, createAgendaDayCache, projectAgenda } from '../src/agendaView';
import { matchesAlarmSelection } from '../src/agendaSelection';
import { alertJobs, freshEntry, type Calendar } from '../src/model';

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
  expect(readableText('#cae211')).toBe('#14161a');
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
    return projectAgenda([entry], [calendar], selection, from, to, { query: 'Daily', color: '#fff' });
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
  expect(cache.peek(next)).toEqual(projectAgenda([entry], [calendar], selection, next, next.plus({ days: 1 }), { query: 'Daily', color: '#fff' }));
  expect(agendaBufferDays).toBe(10);
  const buffered = Array.from({ length: 7 + agendaBufferDays * 2 }, (_, i) => date.plus({ days: i - agendaBufferDays }));
  for (const day of buffered) await cache.read(day, 2);
  expect(buffered.every(day => cache.peek(day) !== undefined)).toBe(true);
  for (let i = 1; i < 12; i++) await cache.read(date.plus({ days: i * 5 }), 2);
  expect(cache.peek(date)).toBeUndefined();
  await cache.read(date, 2);
  expect(cache.peek(date)).toEqual(first);
});

it('centers a date selected from the monthly picker across the available column widths', () => {
  for (const [viewport, column] of [[335, 104], [335, 335 / 3], [335, 335]]) {
    const offset = agendaStartOffset(viewport, column, true);
    expect(offset + viewport / 2).toBeCloseTo(agendaCenterDay * column + column / 2);
    expect(agendaFocusedDay(offset, viewport, column, true)).toBe(agendaCenterDay);
    expect(agendaStartOffset(viewport, column, false)).toBe(agendaCenterDay * column);
  }
});

it('counts only the projected agenda occurrences that overlap each date in the picked month', () => {
  const month = DateTime.fromISO('2028-04-01', { zone: 'America/Sao_Paulo' });
  const calendar: Calendar = { id: 'calendar', name: 'Visível', color: '#eee', mode: 'silent', visible: true };
  const hidden = { ...calendar, id: 'hidden', visible: false };
  const timed = { ...freshEntry('daily', calendar.id, '2028-04-01'), title: 'Daily', zone: 'America/Sao_Paulo',
    startDay: '2028-04-01', endDay: '2028-04-01', startTime: '11:00', endTime: '12:00', frequency: 'daily' as const, until: '2028-04-03' };
  const span = { ...timed, id: 'span', frequency: 'none' as const, startDay: '2028-03-31', endDay: '2028-04-02', endTime: '00:00' };
  const selection = { alarm: false, inPerson: false, unassigned: true };
  const items = projectAgenda([timed, span, { ...timed, id: 'hidden', calendarId: hidden.id }], [calendar, hidden], selection,
    month, month.plus({ months: 1 }), { query: '', color: '#fff' });
  expect([...agendaMonthCounts(items, month)]).toEqual([['2028-04-01', 2], ['2028-04-02', 1], ['2028-04-03', 1]]);
});
