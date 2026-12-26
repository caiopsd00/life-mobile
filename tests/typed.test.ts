import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { columnsMissing } from '../src/timeline/timelineView';
import { typedDay, typedTime } from '../src/ui/typed';

it('entende a hora digitada de vários jeitos e recusa o que não é hora', () => {
  expect(['9', '930', '9:30', '9h30', '9h', '0930', ' 23:59 ', '14:5'].map(typedTime)).toEqual(['09:00', '09:30', '09:30', '09:30', '09:00', '09:30', '23:59', '14:05']);
  expect(['', '24', '1260', '9:60', 'nove', '9:3:0', '-1'].map(typedTime)).toEqual(Array(7).fill(undefined));
});

it('entende a data digitada e, sem o ano, escolhe o mais próximo', () => {
  const near = DateTime.fromISO('2026-12-26');
  expect(['3/1', '20/12', '03/01/27', '030127', '3-1-2027', '0301'].map(text => typedDay(text, near)))
    .toEqual(['2027-01-03', '2026-12-20', '2027-01-03', '2027-01-03', '2027-01-03', '2027-01-03']);
  expect(['31/02', '32/1', '3', 'amanhã', '29/02/2027'].map(text => typedDay(text, near))).toEqual(Array(5).fill(undefined));
});

it('numa janela larga o Cronograma ganha colunas até enchê-la, e no celular continua como era', () => {
  expect([0, 1, 4, 7].map(zoom => columnsMissing(zoom, 0, 400))).toEqual([0, 0, 0, 0]);
  expect(columnsMissing(0, 0, 1128)).toBe(5);
  expect(columnsMissing(1, 745, 1128)).toBe(7);
});
