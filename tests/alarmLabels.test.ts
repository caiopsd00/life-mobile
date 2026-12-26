import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { nextRingLabel, offLabel, repeatLabel } from '../core/alarms/alarmLabels';
import { freshEntry } from '../core/model';

const alarm = (data: Partial<ReturnType<typeof freshEntry>>) => ({ ...freshEntry('a', null, '2027-01-04', 'alarm'), ...data });

it('descreve a repetição de forma curta', () => {
  expect(repeatLabel(alarm({ frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] }))).toBe('Todos os dias');
  expect(repeatLabel(alarm({ frequency: 'weekly', weekdays: [5, 1, 2, 3, 4] }))).toBe('Dias úteis');
  expect(repeatLabel(alarm({ frequency: 'weekly', weekdays: [6, 7] }))).toBe('Fins de semana');
  expect(repeatLabel(alarm({ frequency: 'weekly', weekdays: [1, 3] }))).toBe('Seg, Qua');
  expect(repeatLabel(alarm({ frequency: 'weekly', weekdays: [1, 3], interval: 2 }))).toBe('A cada 2 semanas · Seg, Qua');
  expect(repeatLabel(alarm({ frequency: 'daily', interval: 3 }))).toBe('A cada 3 dias');
  expect(repeatLabel(alarm({ frequency: 'none' }))).toBe('Uma vez');
});

it('mostra o próximo disparo com dia relativo e tempo restante, e o desligado, com quando tocaria', () => {
  const now = DateTime.fromISO('2027-01-04T22:48', { zone: 'America/Sao_Paulo' });
  expect(nextRingLabel(now.set({ hour: 23, minute: 0 }), now)).toBe('Hoje, 23:00 · em 12 min');
  expect(nextRingLabel(DateTime.fromISO('2027-01-05T07:00', { zone: now.zone }), now)).toBe('Amanhã, 07:00 · em 8 h 12 min');
  expect(nextRingLabel(DateTime.fromISO('2027-01-08T07:00', { zone: now.zone }), now)).toBe('sex., 07:00 · em 3 dias');
  expect(nextRingLabel(DateTime.fromISO('2027-01-20T07:00', { zone: now.zone }), now)).toBe('qua. 20/01, 07:00 · em 15 dias');
  expect(offLabel(+DateTime.fromISO('2027-01-05T07:00', { zone: now.zone }), now)).toBe('Amanhã, 07:00 · desligado');
  expect(offLabel(undefined, now)).toBe('Desligado');
});
