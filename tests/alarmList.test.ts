import { DateTime, Settings } from 'luxon';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { activationNotice } from '../src/alarms/alarmLabels';
import { alarmCards, alarmDispatchKey, firstRing, groupAlarmCards, nextRingCards, snoozesBySource, waitingRing } from '../src/alarms/alarmList';
import { bulkPostponeMoves, postponedLabel, postponeTarget } from '../src/alarms/postpone';
import { changedAlarmEntries, dismissNextRing, editAlarmInBulk, onlyGroupChanged, saveEventAlarm, setAlarmActive } from '../src/alarms/alarmEdits';
import { dismissedCards } from '../src/alarms/dismissals';
import { quickAlarm, quickAlarmTime } from '../src/alarms/quickAlarm';
import { builtInDefaults } from '../src/settings/creationDefaults';
import { alarmSource, eventAlarms, freshEntry, nextAlarmFiring, type Entry } from '../src/model';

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

it('mostra o despertador adiado com o novo horário e mantém o seguinte no horário normal', () => {
  const daily = alarm('remedio', { startTime: '06:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const from = alarmCards([daily], now)[0].nextAt!;
  expect(postponedLabel(from, 180, now)).toBe('amanhã às 09:00');
  expect(postponedLabel(+now, 30, now)).toBe('às 23:35');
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
  expect(activationNotice(on, eventAlarms(on)[0].id, now)).toBe('Despertador ativado · toca em 25 min');
  const passed = alarm('passed', { startTime: '22:00', enabled: false });
  const tomorrow = setAlarmActive(passed, eventAlarms(passed)[0], true, now);
  expect(activationNotice(tomorrow, eventAlarms(tomorrow)[0].id, now)).toBe('Despertador ativado · toca em 22 h 55 min');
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
    { source: 'Acordar', at: at('2027-01-07T07:00'), dismissedAt: at('2027-01-07T07:03'), how: 'ring' },
    { source: 'apagado', at: at('2027-01-07T22:30'), dismissedAt: at('2027-01-06T21:00'), how: 'upcoming' },
    { source: 'Acordar', at: at('2027-01-07T07:10'), dismissedAt: at('2027-01-07T07:12'), how: 'snooze' },
  ], now);
  expect(cards.map(({ title, when, detail }) => [title, when, detail])).toEqual([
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
  const saved = saveEventAlarm(entry, { ...entry.alarms[1], alarmOffset: 90 });
  expect(saved).toEqual({ ...entry, alarms: [first, { ...first, id: 'segundo', alarmOffset: 90, alarmEnabled: true }] });
  // Só o grupo mudou: continua desligado.
  expect(eventAlarms(saveEventAlarm(entry, { ...entry.alarms[1], alarmGroup: 'Escola' }))[1]).toMatchObject({ alarmGroup: 'Escola', alarmEnabled: false });
});

it('reconhece quando só o grupo do despertador mudou', () => {
  const clock = alarm('cedo', { startTime: '06:00', enabled: false });
  // O editor grava no despertador as configurações que antes valiam por padrão.
  const { id: _id, ...settings } = eventAlarms(clock)[0];
  const filed = { ...clock, ...settings, alarmGroup: 'Manhã' };
  expect(onlyGroupChanged(clock, filed)).toBe(true);
  expect(onlyGroupChanged(clock, { ...filed, startTime: '07:00' })).toBe(false);
  expect(onlyGroupChanged(clock, { ...filed, snooze: clock.snooze + 5 })).toBe(false);
  expect(onlyGroupChanged(clock, { ...clock })).toBe(false);
});

it('muda em massa dois despertadores do mesmo compromisso sem perder nenhuma mudança', () => {
  const event: Entry = { ...freshEntry('aula', 'agenda', '2027-01-08'), zone, title: 'Aula', mode: 'alarm', startTime: '10:00', endTime: '11:00' };
  const [first] = eventAlarms(event);
  const entry = { ...event, alarms: [first, { ...first, id: 'segundo', alarmOffset: 60 }] };
  const clock = alarm('cedo', { startTime: '06:00' });
  const cards = [{ entry, alarm: entry.alarms[0] }, { entry, alarm: entry.alarms[1] }, { entry: clock, alarm: eventAlarms(clock)[0] }];
  const [lesson, morning] = changedAlarmEntries(cards, (item, chosen) => setAlarmActive(item, chosen, false, now));
  expect(eventAlarms(lesson).map(item => item.alarmEnabled)).toEqual([false, false]);
  expect(morning.enabled).toBe(false);
});

it('edita em massa só os ajustes marcados e mantém o horário de cada despertador', () => {
  const event: Entry = { ...freshEntry('aula', 'agenda', '2027-01-08'), zone, title: 'Aula', mode: 'alarm', startTime: '10:00', endTime: '11:00' };
  const [first] = eventAlarms(event);
  const lesson = { ...event, alarms: [{ ...first, snooze: 5, alarmSkipDay: '2027-01-08' }] };
  const clock = alarm('cedo', { startTime: '06:00', snooze: 15, skipDay: '2027-01-08' });
  const model = { ...first, snooze: 20, vibrate: false, alarmGroup: 'Trabalho', alarmPause: { startDay: '2027-02-01', endDay: '2027-02-05' }, weekdays: [1, 3, 5] };
  const changed = editAlarmInBulk(lesson, lesson.alarms[0], new Set(['snooze', 'group', 'pause', 'repeat'] as const), model, now);
  expect(eventAlarms(changed)[0]).toEqual({ ...lesson.alarms[0], snooze: 20, alarmGroup: 'Trabalho', alarmPause: model.alarmPause, alarmSkipDay: '' });
  expect(changed).toMatchObject({ startTime: '10:00', frequency: 'none' });
  const morning = editAlarmInBulk(clock, eventAlarms(clock)[0], new Set(['snooze', 'repeat'] as const), model, now);
  expect(morning).toMatchObject({ snooze: 20, vibrate: true, startTime: '06:00', frequency: 'weekly', weekdays: [1, 3, 5], skipDay: '2027-01-08', startDay: '2027-01-08' });
});

it('adia em massa por um tempo ou todos para o mesmo horário, cada soneca por si', () => {
  const daily = (id: string, startTime: string) => alarm(id, { startTime, frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] });
  const snoozed = snoozesBySource([['a', 5], ['b', 15]].map(([source, ago]) => (
    { source: String(source), at: +now.plus({ minutes: 5 }), original: +now.minus({ minutes: Number(ago) }) })));
  const cards = alarmCards([daily('a', '23:00'), daily('b', '22:50'), daily('cedo', '06:00'), daily('tarde', '21:00')], now, snoozed);
  const by = bulkPostponeMoves(cards, { minutes: 30 });
  expect(by.moves.map(move => [move.source, move.minutes])).toEqual([['cedo', 30], ['tarde', 30], ['b', 30], ['a', 30]]);
  expect(by.skipped).toBe(0);
  // The time alone falls on the first day that still postpones one of them; the day can also be chosen.
  const rings = cards.map(card => waitingRing(card)!);
  const target = postponeTarget('2027-01-07', '07:00', rings);
  expect(target.toISO()).toBe('2027-01-08T07:00:00.000-03:00');
  const to = bulkPostponeMoves(cards, { at: +target });
  expect(to.moves.map(move => [move.source, move.minutes])).toEqual([['cedo', 60], ['b', 470], ['a', 470]]);
  expect(to.skipped).toBe(1);
  const later = postponeTarget('2027-01-20', '07:00', rings);
  expect(later.toISODate()).toBe('2027-01-20');
  expect(bulkPostponeMoves(cards, { at: +later }).skipped).toBe(0);
});
