import ICAL from 'ical.js';
import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  alarmCards, alarmDispatchKey, distinctAlarmCards, firstRing, groupAlarmCards, nextRingCards, snoozesBySource, upcomingRingCards, waitingRing,
} from '../core/alarms/alarmList';
import { type PanelAlarm, urgentMoves, whyNotMove, whyNotMoveAll, withPanelAlarms } from '../core/alarms/panelAlarms';
import { againToday, moveTarget, ringLabel, ringMoves } from '../core/alarms/move';
import { dismissNextRing, alarmChanges, changedAlarms, changesInBulk, editAlarm, editAlarmInBulk, saveAlarmEdits, setAlarmActive } from '../core/alarms/alarmEdits';
import { dismissedCards } from '../core/alarms/dismissals';
import { quickAlarm, quickAlarmTime } from '../core/alarms/quickAlarm';
import { activationNotice, type QuietNow, savedNotice } from '../core/alarms/quiet';
import { builtInDefaults } from '../core/settings/creationDefaults';
import { alarmSource, eventAlarms, freshEntry, newEventAlarm, nextAlarmFiring, passedAlarmJob, type Entry } from '../core/model';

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

it('em Só próximos mostra só os ligados, na ordem do próximo toque, com a soneca no lugar do horário', () => {
  const daily = { frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const cards = alarmCards([
    alarm('noite', { startTime: '23:00', ...daily }),
    alarm('manha', { startTime: '07:00', ...daily }),
    alarm('desligado', { startTime: '06:00', ...daily, enabled: false }),
    alarm('soneca', { startTime: '10:05', ...daily }),
  ], now, snoozesBySource([{ source: 'soneca', at: +now + 10 * 60_000, original: +now }]));
  expect(nextRingCards(cards).map(card => card.title)).toEqual(['soneca', 'manha', 'noite']);
  // One of the repeated rings postponed for days: the following ones still come first.
  const from = +DateTime.fromISO('2027-01-08T10:05', { zone });
  const [far] = alarmCards([cards.find(card => card.title === 'soneca')!.entry], now,
    snoozesBySource([{ source: 'soneca', at: +now.plus({ days: 5 }), original: from }]), new Set([alarmDispatchKey('soneca', from)]));
  expect(firstRing(far)).toBe(+DateTime.fromISO('2027-01-09T10:05', { zone }));
  expect(waitingRing(far)).toBe(+now.plus({ days: 5 }));
  // A switch just moved counts before the list reloads.
  expect(nextRingCards(cards, card => card.title !== 'manha').map(card => card.title)).toEqual(['soneca', 'noite']);
});

it('em Só próximos, os adiados para o mesmo horário ficam na ordem do horário original, mesmo passando da meia-noite', () => {
  const daily = { frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const until = +DateTime.fromISO('2027-01-08T10:00', { zone });
  const late = +DateTime.fromISO('2027-01-08T00:30', { zone });
  const ownTime = (source: string, day: string) => +DateTime.fromISO(`2027-01-${day}T${source.slice(2)}`, { zone });
  const cards = alarmCards([
    alarm('a 08:45', { startTime: '08:45', ...daily }), alarm('b 08:30', { startTime: '08:30', ...daily }),
    alarm('c 10:00', { startTime: '10:00', ...daily }), alarm('d 07:00', { startTime: '07:00', ...daily }),
    alarm('e 00:10', { startTime: '00:10', ...daily }), alarm('f 23:50', { startTime: '23:50', ...daily }),
  ], now, snoozesBySource([...['a 08:45', 'b 08:30', 'd 07:00'].map(source => ({ source, at: until, original: ownTime(source, '08') })),
    { source: 'e 00:10', at: late, original: ownTime('e 00:10', '08') }, { source: 'f 23:50', at: late, original: ownTime('f 23:50', '07') }]));
  expect(nextRingCards(cards).map(card => card.title)).toEqual(['f 23:50', 'e 00:10', 'd 07:00', 'b 08:30', 'a 08:45', 'c 10:00']);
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
  expect(card).toMatchObject({ nextDay: '2027-01-08', dayLabel: 'Todos os dias' });
  expect(waitingRing(card)).toBe(card.nextAt);
  const skipped = dismissNextRing(daily, card.alarm, card.nextDay!, now);
  const [after] = alarmCards([skipped], now);
  expect(after).toMatchObject({ active: true, nextDay: '2027-01-09', dayLabel: 'Toca sábado' });
  // Dismissing one more keeps the first one dismissed, and the days gone by are forgotten.
  const twice = dismissNextRing(skipped, after.alarm, after.nextDay!, now);
  expect(alarmCards([twice], now)[0]).toMatchObject({ nextDay: '2027-01-10', dayLabel: 'Toca domingo' });
  expect(dismissNextRing(twice, after.alarm, '2027-01-10', now.plus({ days: 2 })).skipDay).toBe('2027-01-09 2027-01-10');
  // The same card, read again after it rang, moves on to the following ring.
  expect(alarmCards([twice], DateTime.fromISO('2027-01-10T06:01', { zone }))[0]).toMatchObject({ nextDay: '2027-01-11', dayLabel: 'Todos os dias' });
  // One of a commitment weeks ahead too.
  const event = { ...freshEntry('viagem', 'agenda', '2027-02-20'), zone, startTime: '10:00', endTime: '11:00', mode: 'alarm' as const, alarmOffset: 30 };
  const [far] = alarmCards([event], now);
  expect(waitingRing(far)).toBe(+DateTime.fromISO('2027-02-20T09:30', { zone }));
  expect(alarmCards([dismissNextRing(event, far.alarm, far.nextDay!, now)], now)[0]).toMatchObject({ active: false, canRing: true });
  const once = alarm('agora', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '23:06' });
  expect(dismissNextRing(once, eventAlarms(once)[0], '2027-01-07').enabled).toBe(false);
  const snoozed = alarmCards([alarm('soneca', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '23:00' })], now,
    snoozesBySource([{ source: 'soneca', at: +now.plus({ minutes: 12 }), original: +now }]))[0];
  expect(waitingRing(snoozed)).toBe(+now.plus({ minutes: 12 }));
});

it('mostra o despertador deslocado com o novo horário e mantém o seguinte no horário normal', () => {
  const daily = alarm('remedio', { startTime: '06:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const from = alarmCards([daily], now)[0].nextAt!;
  expect(ringLabel(from, now)).toBe('amanhã às 06:00');
  expect(ringLabel(+now, now)).toBe('23:05');
  const [card] = alarmCards([daily], now, snoozesBySource([{ source: 'remedio', at: from + 180 * 60_000, original: from, postponedFrom: from }]),
    new Set([alarmDispatchKey('remedio', from)]));
  expect(card).toMatchObject({ active: true, snoozedUntil: from + 180 * 60_000, postponedFrom: from, nextDay: '2027-01-09' });
});

it('o despertador de evento adiado ou em soneca mostra o próprio horário, e não o do evento nem o do próximo toque', () => {
  const event = { ...freshEntry('filme', 'agenda', '2027-01-07'), zone, title: 'Filme', startTime: '23:59', endTime: '23:59',
    mode: 'alarm' as const, alarmOffset: 120 };
  const original = +DateTime.fromISO('2027-01-07T21:59', { zone });
  const card = (entry: Entry, postponedFrom?: number) => alarmCards([entry], now, snoozesBySource([
    { source: alarmSource(entry, eventAlarms(entry)[0]), at: +now.plus({ minutes: 10 }), original, postponedFrom }]))[0];
  expect(card(event, original)).toMatchObject({ time: '21:59', dayLabel: 'Hoje', active: true });
  expect(card(event)).toMatchObject({ time: '21:59', dayLabel: 'Hoje' });
  // The series rings again tomorrow, at another time.
  const series = { ...event, startDay: '2027-01-08', endDay: '2027-01-08', startTime: '10:30', endTime: '11:00', frequency: 'daily' as const };
  expect(card(series, original)).toMatchObject({ time: '21:59', dayLabel: 'Hoje', nextDay: '2027-01-08' });
  // A clock alarm in a snooze taken on a trip still says its own time, not that time as read here.
  const pill = alarm('remedio', { startTime: '21:00', frequency: 'daily' });
  expect(card(pill)).toMatchObject({ time: '21:00', snoozedUntil: +now.plus({ minutes: 10 }) });
});

it('tira da lista o despertador de um compromisso único que já passou e o mostra de novo se o compromisso se repetir', () => {
  const event = { ...freshEntry('reuniao', 'agenda', '2027-01-06'), zone, title: 'Reunião', startTime: '10:00', endTime: '11:00',
    endDay: '2027-01-06', mode: 'alarm' as const, alarmOffset: 30 };
  expect(alarmCards([event], now)).toEqual([]);
  expect(eventAlarms(event)).toHaveLength(1);
  expect(alarmCards([{ ...event, frequency: 'daily' }], now)).toHaveLength(1);
  // A clock alarm that already rang stays, as in clock apps.
  expect(alarmCards([alarm('unico', { startDay: '2027-01-06', endDay: '2027-01-06', startTime: '07:00', enabled: false })], now)).toHaveLength(1);
});

it('saves a quick alarm five clock minutes ahead even across midnight', () => {
  const late = DateTime.fromISO('2027-01-07T23:57:22', { zone });
  if (!late.isValid) throw new Error('Invalid fixture date');
  const time = quickAlarmTime(late);
  expect(time).toBe('00:02');
  const saved = quickAlarm('quick', time, { ...builtInDefaults.alarm, vibrate: false, snooze: 13 }, late);
  expect(saved).toMatchObject({ startDay: '2027-01-08', endDay: '2027-01-08', startTime: time, alarmTime: time,
    calendarId: null, frequency: 'none', enabled: true, vibrate: false, snooze: 13 });
  expect(nextAlarmFiring(saved, late)?.at).toBe(+DateTime.fromISO('2027-01-08T00:02', { zone }));
});

it('organizes the flat list into named groups and keeps ungrouped alarms available', () => {
  // Fixed times: freshEntry starts at the current clock hour, which changed the order at night.
  const linked = { ...freshEntry('event', 'calendar', '2027-01-08'), zone, title: 'Event', startTime: '08:00', endTime: '09:00', mode: 'alarm' as const,
    alarms: [{ ...eventAlarms(alarm('clock', {}))[0], alarmGroup: 'rotina da MANHÃ' }] };
  const cards = alarmCards([alarm('without', { startTime: '13:30' }),
    alarm('grouped', { startTime: '06:30', alarmGroup: ' Rotina  da manhã ' }), linked], now);
  const groups = groupAlarmCards(cards);
  expect(groups.map(group => [group.title, group.data.map(card => card.entry.id)])).toEqual([
    ['Rotina da manhã', ['grouped', 'event']], ['Sem grupo', ['without']],
  ]);
});

it('avisa ao ativar em quanto tempo o despertador toca, inclusive quando o horário já passou', () => {
  const soon = alarm('soon', { startTime: '23:30', enabled: false });
  const on = setAlarmActive(soon, eventAlarms(soon)[0], true, now);
  expect(activationNotice([{ entry: on, alarm: eventAlarms(on)[0] }], now)).toBe('Despertador ativado · toca em 25 min');
  const passed = alarm('passed', { startTime: '22:00', enabled: false });
  const tomorrow = setAlarmActive(passed, eventAlarms(passed)[0], true, now);
  expect(activationNotice([{ entry: tomorrow, alarm: eventAlarms(tomorrow)[0] }], now)).toBe('Despertador ativado · toca em 22 h 55 min');
});

it('shows the next eligible firing after a notification dispenses one occurrence', () => {
  const repeating = alarm('daily', { startTime: '23:30', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const standalone = alarm('once', { startTime: '23:40' });
  const upcoming = alarmCards([repeating, standalone], now);
  const dispensed = new Set(upcoming.map(card => alarmDispatchKey(card.source, card.nextAt!)));
  const cards = alarmCards([repeating, standalone], now, new Map(), dispensed);
  expect(cards.find(card => card.source === 'daily')).toMatchObject({ active: true, nextDay: '2027-01-08' });
  expect(cards.find(card => card.source === 'once')).toMatchObject({ active: false, canRing: true });
});

it('lista os desativados do mais recente ao mais antigo, com o horário da desativação e o nome do despertador', () => {
  const at = (time: string) => +DateTime.fromISO(time, { zone });
  const cards = dismissedCards([alarm('Acordar', { startTime: '07:00' })], [
    { source: 'Acordar', at: at('2027-01-07T07:00'), original: at('2027-01-07T07:00'), dismissedAt: at('2027-01-07T07:03'), how: 'ring' },
    { source: 'apagado', at: at('2027-01-07T22:30'), original: at('2027-01-07T22:30'), dismissedAt: at('2027-01-06T21:00'), how: 'upcoming' },
    { source: 'Acordar', at: at('2027-01-07T07:10'), original: at('2027-01-07T07:10'), dismissedAt: at('2027-01-07T07:12'), how: 'snooze' },
    { source: 'Acordar', at: at('2027-01-07T07:40'), original: at('2027-01-07T07:40'), dismissedAt: at('2027-01-07T07:13'), how: 'snooze' },
  ], now);
  expect(cards.map(({ title, when, detail }) => [title, when, detail])).toEqual([
    ['Acordar', '07:13', 'Soneca desativada · tocaria às 07:40'],
    ['Acordar', '07:12', 'Soneca desativada · tocou às 07:10'],
    ['Acordar', '07:03', 'Desativado tocando · tocou às 07:00'],
    ['Despertador excluído', 'Ontem, 21:00', 'Dispensado antes de tocar · tocaria às 22:30'],
  ]);
  expect(cards[0].alarm?.id).toBe(eventAlarms(cards[0].entry!)[0].id);
});

it('salva só o despertador editado do compromisso e o liga, como num despertador avulso', () => {
  const event: Entry = { ...freshEntry('reuniao', 'agenda', '2027-01-08'), zone, title: 'Reunião', mode: 'alarm', startTime: '10:00', endTime: '11:00' };
  const [first] = eventAlarms(event);
  const entry = { ...event, alarms: [first, { ...first, id: 'segundo', alarmOffset: 60, alarmEnabled: false }] };
  const settings = alarmChanges(entry.alarms[1], { ...entry.alarms[1], alarmOffset: 90, alarmGroup: '' });
  expect(settings).toEqual({ alarmOffset: 90 });
  const saved = editAlarm(entry, entry.alarms[1], settings, now);
  expect(saved).toEqual({ ...entry, alarms: [first, { ...first, id: 'segundo', alarmOffset: 90, alarmEnabled: true, alarmSkipDay: '', alarmPause: null }] });
});

it('salvar qualquer mudança liga o despertador desligado, pausado ou com toque dispensado, menos quando a mudança é desligar', () => {
  const daily = alarm('cedo', { startTime: '06:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const paused = { startDay: '2027-01-05', endDay: '2027-01-20' };
  const silent = { ...daily, enabled: false, skipDay: '2027-01-08', alarmPause: paused };
  // Basta o grupo.
  expect(saveAlarmEdits(silent, { ...silent, alarmGroup: 'Manhã' }, now)).toMatchObject({ enabled: true, skipDay: '', alarmPause: null, alarmGroup: 'Manhã' });
  expect(saveAlarmEdits(silent, { ...silent, alarmGroup: '' }, now)).toEqual({ ...silent, alarmGroup: '' });
  expect(saveAlarmEdits(daily, { ...daily, enabled: false, snooze: 7 }, now).enabled).toBe(false);
  // Pular mais um dia não é mudar o despertador: não traz de volta o que já estava dispensado. Deixar de pular, sim.
  expect(changedAlarms(daily, { ...daily, skipDay: '2027-01-09' })).toEqual([]);
  expect(changedAlarms({ ...daily, skipDay: '2027-01-08 2027-01-09' }, { ...daily, skipDay: '2027-01-09' })).toHaveLength(1);
  // A pausa escolhida agora fica, e a que ainda não começou também.
  expect(saveAlarmEdits({ ...silent, alarmPause: undefined }, silent, now)).toMatchObject({ enabled: true, alarmPause: paused });
  const later = { startDay: '2027-02-01' };
  expect(saveAlarmEdits({ ...daily, alarmPause: later }, { ...daily, alarmPause: later, title: 'Remédio' }, now).alarmPause).toEqual(later);
  // Num compromisso, só o despertador mudado; o que já existia e o novo ficam como estão.
  const event: Entry = { ...freshEntry('aula', 'agenda', '2027-01-08'), zone, title: 'Aula', mode: 'alarm', startTime: '10:00', endTime: '11:00',
    alarms: ['a', 'b'].map(id => ({ ...newEventAlarm(id), alarmEnabled: false })) };
  const saved = saveAlarmEdits(event, { ...event, title: 'Outra', alarms: [event.alarms![0], { ...event.alarms![1], snooze: 7 }, { ...newEventAlarm('c'), alarmEnabled: false }] }, now);
  expect(saved.alarms!.map(item => item.alarmEnabled)).toEqual([false, true, false]);
});

it('edita em massa só os ajustes marcados e mantém o horário de cada despertador', () => {
  const event: Entry = { ...freshEntry('aula', 'agenda', '2027-01-08'), zone, title: 'Aula', mode: 'alarm', startTime: '10:00', endTime: '11:00' };
  const [first] = eventAlarms(event);
  const lesson = { ...event, alarms: [{ ...first, snooze: 5, alarmSkipDay: '2027-01-08' }] };
  const clock = alarm('cedo', { startTime: '06:00', snooze: 15, skipDay: '2027-01-08' });
  const model = { ...first, snooze: 20, vibrate: false, alarmGroup: 'Trabalho', alarmPause: { startDay: '2027-02-01', endDay: '2027-02-05' }, weekdays: [1, 3, 5] };
  const changed = editAlarmInBulk(lesson, lesson.alarms[0], new Set(['snooze', 'group', 'pause', 'repeat'] as const), model, now);
  expect(eventAlarms(changed)[0]).toEqual({ ...lesson.alarms[0], snooze: 20, alarmGroup: 'Trabalho', alarmPause: model.alarmPause, alarmSkipDay: '', alarmEnabled: true });
  expect(changed).toMatchObject({ startTime: '10:00', frequency: 'none' });
  const morning = editAlarmInBulk(clock, eventAlarms(clock)[0], new Set(['snooze', 'repeat'] as const), model, now);
  expect(morning).toMatchObject({ snooze: 20, vibrate: true, startTime: '06:00', frequency: 'weekly', weekdays: [1, 3, 5], skipDay: '', startDay: '2027-01-08' });
  // Aplicar o que todos já têm não muda nada, nem liga ninguém.
  const off = { entry: { ...clock, enabled: false }, alarm: eventAlarms(clock)[0] };
  expect(changesInBulk([off], new Set(['snooze'] as const), { ...model, snooze: 15 })).toBe(false);
  expect(changesInBulk([off], new Set(['snooze'] as const), model)).toBe(true);
});

it('desloca todos para o mesmo horário, para frente ou para trás, cada soneca por si', () => {
  const daily = (id: string, startTime: string) => alarm(id, { startTime, frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const soneca = { source: 'a', at: +now.plus({ minutes: 5 }), original: +now.minus({ minutes: 5 }) };
  const cards = alarmCards([daily('a', '23:00'), daily('cedo', '06:00'), daily('sete', '07:00'), daily('tarde', '21:00')], now, snoozesBySource([soneca]));
  // A time already past today is tomorrow's; another day can also be chosen.
  const to = +moveTarget('2027-01-07', '07:00', now);
  expect(DateTime.fromMillis(to).toISO()).toBe('2027-01-08T07:00:00.000-03:00');
  expect(moveTarget('2027-01-20', '07:00', now).toISODate()).toBe('2027-01-20');
  const at = (time: string) => +DateTime.fromISO(`2027-01-08T${time}`, { zone });
  expect(ringMoves(cards, to)).toEqual([{ source: 'cedo', at: at('06:00'), to, waiting: false }, { source: 'tarde', at: at('21:00'), to, waiting: false },
    { source: 'a', at: soneca.at, to, waiting: true }]);
});

it('oferece reativar hoje só o que já passou hoje, mesmo desligado ou dispensado, e mostra o desligado que vai tocar', () => {
  const at = (time: string) => +DateTime.fromISO(`2027-01-07T${time}`, { zone });
  const passed = (entry: Entry) => passedAlarmJob(entry, eventAlarms(entry)[0], now)?.at;
  const daily = alarm('remedio', { startTime: '06:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], enabled: false });
  expect(passed(daily)).toBe(at('06:00'));
  expect(passed({ ...daily, enabled: true, skipDay: '2027-01-07' })).toBe(at('06:00'));
  expect(passed({ ...daily, startDay: '2027-01-08', endDay: '2027-01-08' })).toBe(at('06:00'));
  expect(passed({ ...daily, startTime: '23:30' })).toBeUndefined();
  expect(passed({ ...daily, startDay: '2027-01-08', endDay: '2027-01-08', weekdays: [5] })).toBeUndefined();
  expect(passed(alarm('ontem', { startDay: '2027-01-06', endDay: '2027-01-06', startTime: '07:00' }))).toBeUndefined();
  expect(passed({ ...freshEntry('aula', 'agenda', '2027-01-04'), zone, startTime: '10:00', endTime: '11:00', frequency: 'daily', mode: 'alarm', alarmOffset: 30 })).toBe(at('09:30'));
  const again = { source: 'remedio', at: at('23:40'), original: at('06:00'), postponedFrom: at('06:00') };
  expect(alarmCards([daily], now, snoozesBySource([{ ...again, again: true }]))[0]).toMatchObject({ active: true, time: '06:00', snoozedUntil: at('23:40') });
  expect(alarmCards([daily], now, snoozesBySource([again]))[0].active).toBe(false);
  // Never past midnight: it is only for today.
  expect(againToday(now).toFormat('dd HH:mm')).toBe('07 23:35');
  expect(againToday(now.plus({ minutes: 30 })).toFormat('dd HH:mm')).toBe('07 23:59');
});

it('em Todos mostra um card por despertador de uma série, mesmo com ocorrências guardadas à parte', () => {
  const series = { ...freshEntry('foco', 'agenda', '2027-01-08'), zone, title: 'Foco', startTime: '12:00', endTime: '13:00', mode: 'alarm' as const,
    frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5] };
  const [first, second] = [30, 60].map(alarmOffset => ({ ...eventAlarms(series)[0], id: `a${alarmOffset}`, alarmOffset }));
  const withAlarms = { ...series, alarms: [first, second] };
  // The occurrence of Monday, kept apart with its own alarms of the same leads.
  const monday = { ...freshEntry('foco-seg', 'agenda', '2027-01-11'), zone, title: 'Foco', startTime: '12:00', endTime: '13:00', mode: 'alarm' as const,
    icalParentId: 'foco', alarms: [{ ...first, id: 'b30' }, { ...second, id: 'b60' }] };
  const cards = distinctAlarmCards(alarmCards([withAlarms, monday, alarm('avulso', { startTime: '07:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] })], now));
  expect(cards.map(card => [card.entry.id, card.alarm.id])).toEqual([['avulso', 'primary'], ['foco', 'a60'], ['foco', 'a30']]);
  // O dia que mudou a antecedência do mesmo despertador também é dele, e o quadradinho mostra quem toca primeiro de verdade.
  const shown = (entries: Entry[]) => distinctAlarmCards(alarmCards(entries, now)).map(card => [card.entry.id, card.alarm.id, card.active]);
  const own = (fields: Partial<typeof first>) => ({ ...monday, id: 'foco-sex', startDay: '2027-01-08', endDay: '2027-01-08', startTime: '09:00', endTime: '10:00',
    alarms: [{ ...first, alarmOffset: 45, ...fields }, second] });
  const without = (day: string) => ({ ...withAlarms, recurrenceRange: { excluded: [+DateTime.fromISO(`${day}T12:00`, { zone })] } });
  expect(shown([without('2027-01-08'), own({})])).toEqual([['foco-sex', 'a60', true], ['foco-sex', 'a30', true]]);
  // Com aquele dia desligado, mostra o próximo que toca; com todos desligados, o que tocaria primeiro.
  expect(shown([without('2027-01-08'), own({ alarmEnabled: false })])).toEqual([['foco-sex', 'a60', true], ['foco', 'a30', true]]);
  const off = { ...without('2027-01-08'), alarms: withAlarms.alarms!.map(item => ({ ...item, alarmEnabled: false })) };
  expect(shown([off, { ...own({ alarmEnabled: false }), alarms: [{ ...first, alarmOffset: 45, alarmEnabled: false }] }])).toEqual([['foco-sex', 'a30', false], ['foco', 'a60', false]]);
});

it('em Só próximos mostra cada toque de um despertador repetido, em ordem, só até onde a lista chegou', () => {
  const daily = { frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const entries = [alarm('manha', { startTime: '07:00', ...daily, alarmPause: { startDay: '2027-02-01' } }), alarm('noite', { startTime: '23:00', ...daily }),
    alarm('unico', { startDay: '2027-01-08', endDay: '2027-01-08', startTime: '08:00' })];
  const cards = alarmCards(entries, now);
  // Saturday night's ring was dismissed in Android: it leaves the list, and the next ones stay.
  const skipped = new Set([alarmDispatchKey('noite', +DateTime.fromISO('2027-01-09T23:00', { zone }))]);
  const rings = upcomingRingCards(cards, 6, now, undefined, skipped);
  expect(rings.map(card => [card.title, card.dayLabel, card.time])).toEqual([
    ['manha', 'Amanhã', '07:00'], ['unico', 'Amanhã', '08:00'], ['noite', 'Amanhã', '23:00'], ['manha', 'Sábado', '07:00'],
    ['manha', 'Domingo', '07:00'], ['noite', 'Domingo', '23:00'],
  ]);
  expect(new Set(rings.map(card => card.key)).size).toBe(6);
  expect(upcomingRingCards(cards, 2, now).map(card => card.title)).toEqual(['manha', 'unico']);
  // Uma pausa marcada para depois não esconde o dia de cada toque.
  expect([cards[0].pauseLabel, ...rings.map(card => card.pauseLabel)]).toEqual(['Pausa a partir de 01/02', ...rings.map(() => undefined)]);
  // Quando um toque passa, o escolhido na seleção continua sendo ele, e não o do dia seguinte.
  const shown = (time: string) => upcomingRingCards(alarmCards(entries, DateTime.fromISO(time, { zone })), 6, now).filter(card => card.source === 'manha').map(card => card.key);
  expect(shown('2027-01-08T07:00').slice(0, 2)).toEqual(shown('2027-01-08T06:59').slice(1, 3));
});

it('em Só próximos lista os toques de uma série do Google sem fim, sem travar', () => {
  const google = { ...freshEntry('aula', 'agenda', '2027-01-04'), zone, title: 'Aula', startTime: '19:00', endTime: '20:00', mode: 'alarm' as const,
    alarmOffset: 30, icalSchedule: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;TZID=America/Sao_Paulo:20270104T190000\nDTEND;TZID=America/Sao_Paulo:20270104T200000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\nEND:VEVENT\nEND:VCALENDAR' };
  const rings = upcomingRingCards(alarmCards([google], now), 3, now);
  expect(rings.map(card => [card.dayLabel, card.time])).toEqual([['Segunda-feira', '18:30'], ['Quarta-feira', '18:30'], ['seg., 18/01', '18:30']]);
});

it('acha o toque que já passou hoje numa série antiga do Google sem ler de novo a série desde o começo', () => {
  const series = { ...freshEntry('antiga', 'agenda', '2021-01-04'), zone, title: 'Antiga', startTime: '10:00', endTime: '11:00', mode: 'alarm' as const, icalSeries: true,
    alarms: [{ ...newEventAlarm('semana'), alarmOffset: 7 * 1440 }, { ...newEventAlarm('hora'), alarmOffset: 0 }],
    icalSchedule: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;TZID=America/Sao_Paulo:20210104T100000\nDTEND;TZID=America/Sao_Paulo:20210104T110000\nRRULE:FREQ=DAILY\nEND:VEVENT\nEND:VCALENDAR' };
  const read = vi.spyOn(ICAL.Event.prototype, 'iterator');
  expect(alarmCards([series], now).map(card => card.nextDay)).toEqual(['2027-01-08', '2027-01-15']);
  expect(series.alarms.map(item => passedAlarmJob(series, item, now)?.at)).toEqual(Array(2).fill(+DateTime.fromISO('2027-01-07T10:00', { zone })));
  expect(read).toHaveBeenCalledTimes(1);
  read.mockRestore();
});

it('em Só próximos o toque deslocado ou a soneca é um card próprio, na hora em que vai tocar, sem grudar nos outros toques', () => {
  const ring = (text: string) => +DateTime.fromISO(text, { zone });
  const acordar = alarm('acordar', { startTime: '07:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], alarmPause: { startDay: '2027-02-01' } });
  const show = (waits: { at: string; from: string }[]) => {
    const snoozes = waits.map(wait => ({ source: 'acordar', at: ring(wait.at), original: ring(wait.from), postponedFrom: ring(wait.from) }));
    const dispensed = new Set(waits.map(wait => alarmDispatchKey('acordar', ring(wait.from))));
    const cards = alarmCards([acordar], now, snoozesBySource(snoozes), dispensed);
    return upcomingRingCards(cards, 4, now, undefined, dispensed, snoozes)
      .map(card => [card.pauseLabel ?? card.dayLabel, card.time, card.snoozedUntil === undefined ? '' : DateTime.fromMillis(card.snoozedUntil).toFormat('ccc HH:mm', { locale: 'pt-BR' })]);
  };
  // Friday's ring goes past Saturday's: it waits on Saturday at 08:00, after Saturday's own ring at 07:00.
  expect(show([{ at: '2027-01-09T08:00', from: '2027-01-08T07:00' }])).toEqual([
    ['Sábado', '07:00', ''], ['Sábado', '07:00', 'sáb. 08:00'], ['Domingo', '07:00', ''], ['Segunda-feira', '07:00', '']]);
  // Saturday's ring moved to 09:00: Friday's stays clean, and the moved one shows at its new time.
  expect(show([{ at: '2027-01-09T09:00', from: '2027-01-09T07:00' }])).toEqual([
    ['Amanhã', '07:00', ''], ['Sábado', '07:00', 'sáb. 09:00'], ['Domingo', '07:00', ''], ['Segunda-feira', '07:00', '']]);
  // Two rings of the same alarm moved: both show.
  expect(show([{ at: '2027-01-08T07:30', from: '2027-01-08T07:00' }, { at: '2027-01-09T09:00', from: '2027-01-09T07:00' }])).toEqual([
    ['Amanhã', '07:00', 'sex. 07:30'], ['Sábado', '07:00', 'sáb. 09:00'], ['Domingo', '07:00', ''], ['Segunda-feira', '07:00', '']]);
});

it('o despertador desligado diz quando tocaria, também com o próximo toque dispensado, numa pausa ou já passado', () => {
  const offAt = (entry: Entry) => alarmCards([entry], now).map(card => card.offAt && DateTime.fromMillis(card.offAt, { zone }).toFormat('dd HH:mm'));
  const daily = alarm('diario', { startTime: '07:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const next = offAt({ ...daily, enabled: false });
  expect(next[0]).toMatch(/ 07:00$/);
  expect(offAt(daily)).toEqual([undefined]);
  expect(offAt({ ...daily, enabled: false, skipDay: DateTime.fromMillis(nextAlarmFiring(daily, now)!.at, { zone }).toFormat('yyyy-MM-dd') })).toEqual(next);
  expect(offAt({ ...daily, enabled: false, alarmPause: {} })).toEqual(next);
  expect(offAt(alarm('passou', { startTime: '07:00', startDay: '2026-12-01', enabled: false }))).toEqual(next);
});

it('os despertadores do painel aparecem com os outros, tocam na ordem e mudam de horário, cada um até o seu limite', () => {
  const at = (day: number, hour: number, minutes = 0) => +DateTime.fromObject({ year: 2027, month: 1, day, hour, minute: minutes }, { zone });
  const clock = DateTime.fromMillis(at(7, 12)).setZone(zone);
  const own = alarmCards([alarm('remedio', { startDay: '2027-01-08', endDay: '2027-01-08', startTime: '08:00' })], clock);
  const list: PanelAlarm = { source: 'domo:lista', title: 'Preços do domo', at: at(11, 9), original: at(11, 9), waiting: false, text: '4 noites para mudar no Airbnb.', limit: at(13, 9) };
  const guest: PanelAlarm = { source: 'domo:aprovar', title: 'Mensagem de Bia', at: at(7, 12, 3), original: at(7, 11, 58), waiting: true, limit: at(9, 12) };
  expect(withPanelAlarms(own, [], clock)).toBe(own);
  const cards = withPanelAlarms(own, [list, guest], clock);
  // By the clock in the list, and by when each rings in "Só próximos", once each.
  expect(cards.map(card => [card.time, card.title, card.dayLabel])).toEqual([['08:00', 'remedio', 'Amanhã'], ['09:00', 'Preços do domo', 'Segunda-feira'], ['11:58', 'Mensagem de Bia', 'Hoje']]);
  expect(upcomingRingCards(cards, 10, clock).map(card => [card.source, firstRing(card)])).toEqual([['domo:aprovar', at(7, 12, 3)], ['remedio', at(8, 8)], ['domo:lista', at(11, 9)]]);
  expect(groupAlarmCards(distinctAlarmCards(cards))[0]).toMatchObject({ title: 'Air Domo', data: [{ source: 'domo:lista' }, { source: 'domo:aprovar' }] });
  const [prices, message] = [cards[1], cards[2]];
  expect([prices.panel!.place, message.panel!.place]).toEqual(['air-domo:precos', 'air-domo']);
  expect(prices.panel!.note).toBe('4 noites para mudar no Airbnb. Toca até você responder todas as noites.');
  // Put off, it is one ring moved from its own time.
  const [moved] = withPanelAlarms([], [{ ...list, at: at(11, 14) }], clock);
  expect(moved).toMatchObject({ time: '09:00', snoozedUntil: at(11, 14), postponedFrom: at(11, 9) });
  expect([at(11, 8), at(11, 9), at(13, 9), at(13, 10)].map(to => whyNotMove(moved, to, clock)?.slice(0, 16))).toEqual(['Para tocar antes', undefined, undefined, 'Dá para adiar no']);
  expect(whyNotMove(own[0], at(20, 9), clock)).toBeUndefined();
  // Another message while that one is put off is a second alarm of the same kind.
  expect(withPanelAlarms([], [{ ...guest, source: 'domo:aprovar:1798' }], clock)[0].panel).toMatchObject({ kind: 'aprovar', place: 'air-domo' });
  // Several at once: the urgent ones are named with the time of now and the new one, but one already there; common alarms alone alert of nothing.
  const urgent = (some: typeof cards, to: number) => urgentMoves(some, ringMoves(some, to)).map(move => [move.title, move.at, move.to]);
  expect(urgent(cards, at(9, 9))).toEqual([['Preços do domo', at(11, 9), at(9, 9)], ['Mensagem de Bia', at(7, 12, 3), at(9, 9)]]);
  expect([urgent([cards[0], message], at(7, 12, 3)), urgent(own, at(9, 9))]).toEqual([[], []]);
  expect([at(8, 9), at(9, 13)].map(to => whyNotMoveAll([message], to, clock))).toEqual([undefined, expect.stringMatching(/^Mensagem de Bia: dá para adiar no máximo para /)]);
  expect(whyNotMoveAll([message, prices], at(8, 9), clock)).toMatch(/^Preços do domo: para tocar antes, /);
});

it('a mensagem do dia do painel entra na ordem, diz quando fica pronta, não é urgente e só muda dentro do dia dela', () => {
  const at = (day: number, hour: number) => +DateTime.fromObject({ year: 2027, month: 1, day, hour }, { zone });
  const clock = DateTime.fromMillis(at(7, 8)).setZone(zone);
  const check: PanelAlarm = { source: 'domo:rotina:HMBIA R3 2027-01-07', title: 'Check diário · Bia', at: at(7, 11), original: at(7, 11), waiting: false, limit: at(7, 23), routine: { due: at(7, 11), from: at(7, 0) } };
  const own = alarmCards([alarm('remedio', { startDay: '2027-01-07', endDay: '2027-01-07', startTime: '12:00' })], clock);
  const cards = withPanelAlarms(own, [check, { ...check, source: `${check.source}b`, at: at(7, 13) }], clock);
  expect(upcomingRingCards(cards, 10, clock).map(card => [card.time, card.title, firstRing(card)])).toEqual([['11:00', check.title, at(7, 11)], ['12:00', 'remedio', at(7, 12)], ['11:00', check.title, at(7, 13)]]);
  const [card] = cards;
  expect(card.panel).toMatchObject({ kind: 'aprovar', place: 'air-domo', note: 'Mensagem pronta às 11:00. Só sai com o seu toque.' });
  expect([at(6, 23), at(7, 9), at(7, 23), at(8, 9)].map(to => whyNotMove(card, to, clock)?.slice(0, 22))).toEqual(['A mensagem é desse dia', undefined, undefined, 'A mensagem é desse dia']);
  expect(urgentMoves(cards, ringMoves(cards, at(7, 14)))).toEqual([]);
});

it('o guardado pelo Não perturbe continua ligado, também o do compromisso único que passou, e fala do toque dele', () => {
  const quiet: QuietNow = { standalone: true, agendas: true, except: [], domo: [], until: +DateTime.fromISO('2027-01-08T08:00', { zone }), kept: [] };
  const daily = alarm('diario', { startTime: '22:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const meeting: Entry = { ...freshEntry('reuniao', 'work', '2027-01-07'), zone, title: 'Reunião', startDay: '2027-01-07', endDay: '2027-01-07', startTime: '21:00', endTime: '22:00', mode: 'alarm',
    alarms: [{ ...newEventAlarm('a'), alarmOffset: 0 }] };
  const due = (time: string) => +DateTime.fromISO(`2027-01-07T${time}`, { zone });
  const source = alarmSource(meeting, eventAlarms(meeting)[0]);
  // The one of the meeting was snoozed: the card still says its own time.
  const kept = new Map([['diario', { at: due('22:00'), original: due('22:00') }], [source, { at: due('21:10'), original: due('21:00') }]]);
  expect(alarmCards([daily, meeting], now)).toHaveLength(1);
  const cards = alarmCards([daily, meeting], now, undefined, undefined, kept);
  expect(cards.map(card => [card.title, card.time, card.active, card.kept, card.dayLabel])).toEqual([['Reunião', '21:00', true, due('21:10'), 'Hoje'], ['diario', '22:00', true, due('22:00'), 'Todos os dias']]);
  // In "Só próximos" it comes first, on a card of its own, and the next days follow without it.
  expect(upcomingRingCards(cards, 4, now).map(card => [card.title, card.kept !== undefined])).toEqual([['Reunião', true], ['diario', true], ['diario', false], ['diario', false]]);
  // In a series, the day kept apart whose ring waits is the one shown, before the next one.
  const series: Entry = { ...meeting, id: 'serie', startDay: '2027-01-08', endDay: '2027-01-08', frequency: 'daily' };
  expect(distinctAlarmCards(alarmCards([series, { ...meeting, icalParentId: 'serie' }], now, undefined, undefined, kept)).map(card => [card.entry.id, card.kept])).toEqual([['reuniao', due('21:10')]]);
  // An alarm switched on says that it falls in the silence, and one after the end says when it rings.
  const [early, late] = [alarm('cedo', { startTime: '07:00' }), alarm('tarde', { startTime: '09:00' })].map(entry => ({ entry: setAlarmActive(entry, eventAlarms(entry)[0], true, now), alarm: eventAlarms(entry)[0] }));
  expect(activationNotice([early], now, quiet)).toBe('Despertador ativado · em Não perturbe até amanhã às 08:00');
  expect(savedNotice(early, now, { ...quiet, until: 0 })).toBe('Alarme salvo · em Não perturbe até você desligar');
  expect(savedNotice(late, now, quiet)).toBe('Alarme salvo · Próximo disparo em 9 h 55 min');
  expect(activationNotice([early, late], now, { ...quiet, standalone: false })).toBe('Despertador ativado · toca em 7 h 55 min');
});
