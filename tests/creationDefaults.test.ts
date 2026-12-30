import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import {
  builtInDefaults, calendarDefaults, creationDefaults, customizedDefaults, newCommitment, switchDefaults, withArrivalDefaults,
} from '../core/settings/creationDefaults';
import { entryAlerts, freshEntry, newEventAlarm, planEntryAlerts, validateEntry, type Entry } from '../core/model';

it('usa os padrões embutidos e descarta valores inválidos salvos', () => {
  expect(creationDefaults()).toEqual(builtInDefaults);
  const saved = creationDefaults({ alarm: { snooze: 0, rampSeconds: 45, vibrate: false, sound: 'custom', alarmTone: null }, event: { duration: 90, offsets: [30, 30, -5, 10] } });
  expect(saved.alarm).toMatchObject({ snooze: 10, rampSeconds: 45, vibrate: false, sound: 'default', alarmTone: null });
  expect(saved.event).toMatchObject({ duration: 90, offsets: [10, 30], alarmOffset: builtInDefaults.event.alarmOffset });
  expect(creationDefaults({ alarm: { alarmNoticeOffset: null } }).alarm.alarmNoticeOffset).toBeNull();
});

it('envia o aumento gradual de cada despertador ao Android', () => {
  const zone = 'America/Sao_Paulo';
  const now = DateTime.fromISO('2027-01-07T06:00', { zone });
  const alarm = { ...freshEntry('a', null, '2027-01-07', 'alarm'), zone, title: 'Acordar', startTime: '07:00', rampSeconds: 45 };
  expect(planEntryAlerts(alarm, undefined, now).jobs[0]).toMatchObject({ mode: 'alarm', rampSeconds: 45 });
  const gentle = { ...alarm, rampSeconds: undefined, sound: 'gentle' as const };
  expect(planEntryAlerts(gentle, undefined, now).jobs[0]).toMatchObject({ sound: 'default', rampSeconds: 60 });
  expect(planEntryAlerts({ ...alarm, rampSeconds: undefined }, undefined, now).jobs[0].rampSeconds).toBe(0);
  expect(validateEntry({ ...alarm, rampSeconds: 301 })).toMatch(/aumento gradual/);
});

it('abre um compromisso novo no horário tocado, com os padrões do usuário', () => {
  const calendar = { id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent' as const, visible: true };
  const defaults = creationDefaults({ event: { duration: 90, offsets: [10], notify: true, wake: true, alarmOffset: 20 } });
  const entry = newCommitment('novo', calendar, '2027-01-07', defaults, { time: '23:00', inTimeline: true });
  expect(entry).toMatchObject({ id: 'novo', calendarId: 'casa', startDay: '2027-01-07', startTime: '23:00', endDay: '2027-01-08', endTime: '00:30',
    offsets: [10], alarmOffset: 20, includeInTimeline: true });
  // Pulled over the free hours, it also comes with its end.
  expect(newCommitment('puxado', calendar, '2027-01-07', defaults, { time: '22:30', minutes: 45 })).toMatchObject({ startTime: '22:30', endDay: '2027-01-07', endTime: '23:15', offsets: [10] });
  expect(entryAlerts(entry, calendar)).toEqual({ alarm: true, notification: true });
  expect(entryAlerts(newCommitment('outro', calendar, '2027-01-07', creationDefaults({ event: { notify: false } })), calendar)).toEqual({ alarm: false, notification: false });
});

it('guarda na agenda só o que difere do padrão geral e volta a segui-lo', () => {
  const general = creationDefaults({ alarm: { snooze: 15 }, event: { duration: 45 } });
  const tone = { uri: 'content://som', title: 'Sino' };
  const home = { id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent' as const, visible: true };
  const awake = { ...home, defaults: customizedDefaults(general, home, { event: { wake: true } }) };
  const own = customizedDefaults(general, awake, { alarm: { sound: 'custom', alarmTone: tone } });
  expect(own).toEqual({ event: { wake: true }, alarm: { sound: 'custom', alarmTone: tone } });
  // A later change of the general defaults still reaches what the agenda did not change.
  const later = creationDefaults({ alarm: { snooze: 5 }, event: { duration: 30 } });
  expect(calendarDefaults(later, { ...home, defaults: own })).toEqual({ alarm: { ...later.alarm, sound: 'custom', alarmTone: tone }, event: { ...later.event, wake: true } });
  expect(customizedDefaults(general, awake, { event: { wake: false } })).toBeUndefined();
  expect(calendarDefaults(general, home)).toBe(general);
});

it('não passa notificação nem despertador do padrão geral às agendas de contatos, só o que for ligado nelas', () => {
  const general = creationDefaults({ alarm: { snooze: 15 }, event: { wake: true, offsets: [10] } });
  const contact = { id: 'contato', name: 'Contato', color: '#60a5fa', mode: 'silent' as const, visible: true,
    googleSource: 'contato@example.com', googleReadAccount: 'eu@example.com' };
  expect(calendarDefaults(general, contact)).toEqual({ alarm: general.alarm, event: { ...general.event, notify: false, wake: false } });
  const own = customizedDefaults(general, contact, { event: { notify: true } });
  expect(own).toEqual({ event: { notify: true } });
  expect(calendarDefaults(general, { ...contact, defaults: own }).event).toMatchObject({ notify: true, wake: false, offsets: [10] });
  expect(customizedDefaults(general, { ...contact, defaults: own }, { event: { notify: false } })).toBeUndefined();
  for (const mine of [{ ...contact, googleSource: 'eu@example.com' }, { ...contact, googleSource: undefined }]) {
    expect(calendarDefaults(general, mine)).toBe(general);
  }
});

it('troca o padrão ao trocar a agenda de um compromisso novo, sem mexer no que o usuário escolheu', () => {
  const home = { id: 'casa', name: 'Casa', color: '#60a5fa', mode: 'silent' as const, visible: true };
  const from = creationDefaults();
  const to = creationDefaults({ alarm: { snooze: 3 }, event: { duration: 30, offsets: [10, 60], wake: true, alarmOffset: 90, timeline: true } });
  const opened = newCommitment('novo', home, '2027-01-07', from, { time: '10:00' });
  const switched = switchDefaults(opened, from, to);
  expect(switched).toMatchObject({ endTime: '10:30', offsets: [10, 60], alarmOffset: 90, snooze: 3, includeInTimeline: true });
  expect(entryAlerts(switched)).toEqual({ alarm: true, notification: true });
  expect(switchDefaults(switched, to, from)).toMatchObject({ endTime: '11:00', offsets: [0], mode: 'notification', snooze: 10 });
  const chosen: Entry = { ...opened, endTime: '12:00', offsets: [5], alarms: [newEventAlarm('primary', { alarmOffset: 15 })], attendance: 'online' };
  expect(switchDefaults(chosen, from, to)).toEqual(chosen);
});

it('soma o padrão ao que o evento do Google já traz', () => {
  const defaults = creationDefaults({ event: { offsets: [10], wake: true, alarmOffset: 60 } });
  const arrived = (extra: Partial<Entry>): Entry => ({ ...freshEntry('g', 'casa', '2027-01-07'), title: 'Evento', mode: 'silent', offsets: [],
    notificationTime: '00:00', googleSource: 'casa', googleDetails: { reminders: [], usesDefaultReminders: false }, ...extra });
  expect(withArrivalDefaults(arrived({ mode: 'notification', offsets: [30] }), defaults))
    .toMatchObject({ offsets: [10, 30], alarmOffset: 60, googleAlertOverride: true, mode: 'alarm', notifyWithAlarm: true });
  // Nothing to add: the notifications go on following Google.
  expect(withArrivalDefaults(arrived({ mode: 'notification', offsets: [10, 30] }), defaults).googleAlertOverride).toBeUndefined();
  // All day: the defaults count from 09:00, and Google's own notifications stay as they are.
  expect(withArrivalDefaults(arrived({ allDay: true }), defaults)).toMatchObject({ offsets: [10], notificationTime: '09:00' });
  expect(withArrivalDefaults(arrived({ allDay: true, mode: 'notification', offsets: [1440] }), defaults)).toMatchObject({ offsets: [1440], notificationTime: '00:00' });
  for (const details of [{ eventType: 'workingLocation' }, { attendees: [{ self: true, responseStatus: 'declined' }] }]) {
    const entry = arrived({ googleDetails: { reminders: [], usesDefaultReminders: false, ...details } });
    expect(withArrivalDefaults(entry, defaults)).toBe(entry);
  }
});
