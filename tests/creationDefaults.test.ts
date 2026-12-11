import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { builtInDefaults, creationDefaults } from '../src/creationDefaults';
import { freshEntry, planEntryAlerts, validateEntry } from '../src/model';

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
