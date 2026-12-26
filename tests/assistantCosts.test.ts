import { expect, it } from 'vitest';
import { costByModel, costTotals, periodStarts } from '../core/assistant/costs';

const utc = (iso: string) => Date.parse(`${iso}Z`);
// Domingo, 21:30 em Brasília: já é segunda em UTC, como o OpenRouter conta.
const now = utc('2026-12-14T00:30');

it('conta dia, semana de segunda a domingo e mês em UTC, como o OpenRouter', () => {
  expect(periodStarts(now)).toEqual({ day: utc('2026-12-14T00:00'), week: utc('2026-12-14T00:00'), month: utc('2026-12-01T00:00') });
  expect(periodStarts(utc('2026-12-13T12:00')).week).toBe(utc('2026-12-07T00:00'));
});

it('soma cada período e separa as respostas sem preço', () => {
  const record = [
    { at: utc('2026-11-30T10:00'), model: 'anthropic/claude-opus-5-5', total: 1 },
    { at: utc('2026-12-10T10:00'), model: 'anthropic/claude-opus-5-5', total: 0.5 },
    { at: utc('2026-12-13T23:59'), model: 'google/gemini-3.8-flash', total: 0.25 },
    { at: utc('2026-12-14T00:10'), model: 'google/gemini-3.8-flash', total: 0.1 },
    { at: utc('2026-12-14T00:20'), model: null, total: null },
    // One call of this answer came without a price: what is known adds up, and the total is not complete.
    { at: utc('2026-11-20T10:00'), model: 'google/gemini-3.8-flash', total: 0.4, partial: 1 },
  ];
  const totals = costTotals(record, now);
  expect(totals.day).toEqual({ total: 0.1, unknown: 1, answers: 2 });
  expect(totals.week).toEqual(totals.day);
  expect(totals.month.total).toBeCloseTo(0.85);
  expect(totals.all).toMatchObject({ unknown: 2, answers: 6 });
  expect(totals.all.total).toBeCloseTo(2.25);
  expect(costByModel(record, now).map(({ model, answers }) => [model, answers])).toEqual([
    ['anthropic/claude-opus-5-5', 1], ['google/gemini-3.8-flash', 2], ['Modelo não informado', 1],
  ]);
});
