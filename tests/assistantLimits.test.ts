import { expect, it, vi } from 'vitest';
import { limitBlockMessage, limitStatus, limitStatuses, parseLimit } from '../core/assistant/limits';

vi.mock('expo-secure-store', () => ({}));
const zone = 'America/Sao_Paulo';
const at = (iso: string) => Date.parse(`${iso}-03:00`);
const record = [
  { at: at('2026-12-15T08:00'), model: 'm', total: 0.3 },
  { at: at('2026-12-15T12:30'), model: 'm', total: 0.5 },
  { at: at('2026-12-15T14:00'), model: 'm', total: 0.4 },
  { at: at('2026-12-15T14:10'), model: 'm', total: null },
];

it('abre a janela de 5 horas na primeira resposta depois da anterior e soma só o que caiu nela', () => {
  // 08:00–13:00 acabou; a janela atual começou às 14:00, não às 12:30.
  const now = at('2026-12-15T15:00');
  expect(limitStatus(record, 'session', { usd: 1, resetAt: 0 }, now))
    .toEqual({ kind: 'session', usd: 1, spent: 0.4, endsAt: at('2026-12-15T19:00'), reached: false });
  // Sem resposta numa janela aberta, nada conta até a próxima mensagem.
  expect(limitStatus(record, 'session', { usd: 1, resetAt: 0 }, at('2026-12-15T20:00'))).toMatchObject({ spent: 0, endsAt: null });
  const week = limitStatus(record, 'week', { usd: 1, resetAt: 0 }, now);
  expect(week.spent).toBeCloseTo(1.2);
  expect(week).toMatchObject({ endsAt: at('2026-12-22T08:00'), reached: true });
  // Zerar deixa de fora o gasto anterior; limite 0 é sem limite.
  expect(limitStatus(record, 'week', { usd: 1, resetAt: at('2026-12-15T13:00') }, now)).toMatchObject({ spent: 0.4, reached: false });
  expect(limitStatus(record, 'week', { usd: 0, resetAt: 0 }, now).reached).toBe(false);
});

it('bloqueia a mensagem nova com o limite atingido e quando ele renova', () => {
  const now = at('2026-12-15T15:00');
  const limits = { session: { usd: 1, resetAt: 0 }, week: { usd: 1, resetAt: 0 } };
  expect(limitBlockMessage(limitStatuses(record, limits, now), now, zone))
    .toBe('Limite de US$ 1,00 por semana atingido. Renova ter, 22/12, às 08:00. Para continuar antes, aumente ou zere o limite em Controle de custos.');
  expect(limitBlockMessage(limitStatuses(record, { ...limits, week: { usd: 10, resetAt: 0 } }, now), now, zone)).toBeUndefined();
  expect(limitBlockMessage(limitStatuses(record, { ...limits, session: { usd: 0.4, resetAt: 0 } }, now), now, zone))
    .toBe('Limite de US$ 0,40 a cada 5 horas atingido. Renova às 19:00. Para continuar antes, aumente ou zere o limite em Controle de custos.');
});

it('aceita o limite digitado com vírgula ou ponto', () => {
  expect(parseLimit('1,5')).toBe(1.5);
  expect(parseLimit('US$ 10.00')).toBe(10);
  expect(parseLimit('0')).toBe(0);
  expect(parseLimit('')).toBeUndefined();
  expect(parseLimit('-1')).toBeUndefined();
});
