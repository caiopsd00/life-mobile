import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { builtInDefaults, creationDefaults, newCommitment } from '../src/settings/creationDefaults';
import { entryAlerts, freshEntry, planEntryAlerts, validateEntry } from '../src/model';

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
  expect(entryAlerts(entry, calendar)).toEqual({ alarm: true, notification: true });
  expect(entryAlerts(newCommitment('outro', calendar, '2027-01-07', creationDefaults({ event: { notify: false } })), calendar)).toEqual({ alarm: false, notification: false });
});
