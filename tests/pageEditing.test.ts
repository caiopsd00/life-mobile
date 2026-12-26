import { expect, it } from 'vitest';
import { type Calendar, creationCalendars, preferredCreationCalendar } from '../core/model';
import type { AlarmOrder } from '../core/protocol/alarmOrders';
import { notDone, usable, waitingText } from '../web/editingRules';

const agenda = (id: string, more: Partial<Calendar> = {}): Calendar => ({ id, name: id, color: '#123456', mode: 'silent', visible: true, googleSource: id, googleWritable: true, ...more });

it('na página, a agenda que ainda é do celular aparece e não recebe nada, mesmo sendo a preferida', () => {
  const calendars = usable([agenda('Família', { keptByPhone: true, preferred: true }), agenda('Pessoal')]);
  expect(calendars.map(({ id }) => id)).toEqual(['Família', 'Pessoal']);
  expect(creationCalendars(calendars).map(({ id }) => id)).toEqual(['Pessoal']);
  expect(preferredCreationCalendar(calendars)?.id).toBe('Pessoal');
  const own = [agenda('Pessoal')];
  expect(usable(own)).toBe(own);
});

it('o que o celular não conseguiu fazer com um despertador é dito, menos quando outra mudança veio depois', () => {
  const move = (id: number, done: boolean): AlarmOrder => ({ id, at: 0, name: 'moveAlarm', args: ['alarm:a', 1, 2], done });
  const again: AlarmOrder = { id: 3, at: 0, name: 'ringAgain', args: [JSON.stringify({ source: 'alarm:b', at: 1 }), 2], done: false };
  expect(notDone([1], [move(1, false)])).toContain('não deslocou');
  expect(notDone([1, 2], [move(1, false), move(2, true)])).toBeUndefined();
  expect(notDone([1, 3], [move(1, true), again])).toContain('não reativou');
  expect(notDone([], [move(1, false)])).toBeUndefined();
});

it('enquanto a mudança não chega ao celular, a página diz desde quando ele não fala e se um despertador toca logo', () => {
  const now = new Date(2035, 2, 5, 14, 0).getTime();
  const minute = 60_000;
  expect(waitingText(now, now - minute)).toBe('Mudança nos despertadores a caminho do celular.');
  expect(waitingText(now, now - minute, now + 10 * minute)).toContain('Falta pouco');
  expect(waitingText(now, now - 40 * minute, now + 60 * minute)).toBe('Há mudança nos despertadores que não chegou ao celular, sem contato desde as 13:20. Até chegar, ele toca como estava.');
});
