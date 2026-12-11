import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { alarmCards, dismissNextRing, setAlarmActive } from '../src/alarmList';
import { eventAlarms, freshEntry, type Entry } from '../src/model';

const zone = 'America/Sao_Paulo';
const now = DateTime.fromISO('2027-01-07T23:05', { zone }); // quinta-feira
let previousZone: typeof Settings.defaultZone;
beforeAll(() => { previousZone = Settings.defaultZone; Settings.defaultZone = zone; });
afterAll(() => { Settings.defaultZone = previousZone; });

const alarm = (id: string, data: Partial<Entry>): Entry => ({ ...freshEntry(id, null, '2027-01-07', 'alarm'), zone, title: id, ...data });

it('mantém a ordem do relógio com despertadores ligados e desligados', () => {
  const cards = alarmCards([
    alarm('noite', { startTime: '23:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] }),
    alarm('manha', { startTime: '07:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], enabled: false }),
    alarm('almoco', { startTime: '12:30', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5] }),
  ], now);
  expect(cards.map(card => [card.title, card.active])).toEqual([['manha', false], ['almoco', true], ['noite', true]]);
  expect(cards.map(card => card.dayLabel)).toEqual(['Todos os dias', 'Dias úteis', 'Todos os dias']);
});

it('mostra desligado o despertador único que já tocou e religa para a próxima ocorrência', () => {
  const rang = alarm('unico', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '07:00' });
  const [card] = alarmCards([rang], now);
  expect(card).toMatchObject({ active: false, canRing: true, time: '07:00', dayLabel: 'Amanhã' });
  const on = setAlarmActive(rang, eventAlarms(rang)[0], true, now);
  expect(on).toMatchObject({ enabled: true, startDay: '2027-01-08' });
  expect(alarmCards([on], now)[0]).toMatchObject({ active: true, dayLabel: 'Amanhã' });
  // Ainda hoje, se o horário não passou.
  const later = setAlarmActive(alarm('tarde', { startDay: '2027-01-02', endDay: '2027-01-02', startTime: '23:30', enabled: false }),
    eventAlarms(rang)[0], true, now);
  expect(later.startDay).toBe('2027-01-07');
});

it('ativar remove uma pausa em andamento, mas preserva uma pausa futura', () => {
  const paused = alarm('pausado', { startTime: '07:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5], alarmPause: { startDay: '2027-01-05' } });
  expect(alarmCards([paused], now)[0]).toMatchObject({ active: false, pauseLabel: 'Pausado' });
  expect(setAlarmActive(paused, eventAlarms(paused)[0], true, now).alarmPause).toBeNull();
  const future = { ...paused, alarmPause: { startDay: '2027-02-01', endDay: '2027-02-05' } };
  expect(setAlarmActive(future, eventAlarms(future)[0], true, now).alarmPause).toEqual(future.alarmPause);
  const resumes = { ...paused, alarmPause: { startDay: '2027-01-05', endDay: '2027-01-08' } };
  expect(alarmCards([resumes], now)[0].pauseLabel).toBe('Retomar sábado');
});

it('permite dispensar só o próximo toque e mostra a soneca pendente', () => {
  const daily = alarm('cedo', { startTime: '06:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const [card] = alarmCards([daily], now);
  expect(card).toMatchObject({ dismissible: true, nextDay: '2027-01-08' });
  const skipped = dismissNextRing(daily, card.alarm, card.nextDay!);
  expect(alarmCards([skipped], now)[0]).toMatchObject({ active: true, nextDay: '2027-01-09', dayLabel: 'Todos os dias' });
  const far = alarmCards([alarm('tarde', { startTime: '21:20', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] })], now)[0];
  expect(far.dismissible).toBe(false);
  const once = alarm('agora', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '23:06' });
  expect(dismissNextRing(once, eventAlarms(once)[0], '2027-01-07').enabled).toBe(false);
  const snoozed = alarmCards([alarm('soneca', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '23:00' })], now,
    new Map([['soneca', +now.plus({ minutes: 12 })]]))[0];
  expect(snoozed).toMatchObject({ active: true, dismissible: false });
});

it('não deixa ligar o despertador de um compromisso que já passou', () => {
  const event = { ...freshEntry('reuniao', 'agenda', '2027-01-06'), zone, title: 'Reunião', startTime: '10:00', endTime: '11:00',
    endDay: '2027-01-06', mode: 'alarm' as const, alarmOffset: 30 };
  const [card] = alarmCards([event], now);
  expect(card).toMatchObject({ active: false, canRing: false, time: '10:00' });
});
