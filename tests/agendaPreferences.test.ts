import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { parseCalendarFile } from '../core/model/calendarImport';
import { localGoogleEventSettings } from '../core/googleCalendar/update';
import { editImportedTiming } from '../core/model/icalSchedule';
import { moveException } from '../core/model/recurringEvents';
import {
  alarmPauseFor, appearsInTimeline, changeEntryAlert, entryAlerts, freshEntry, hasAlarm, legacyEntry, maxRingMinutes, maxSnooze, newEventAlarm,
  alarmToSave, nextAlarmTime, occurrences, scheduleStandaloneAlarm, selectAlarmPauseDay, validateEntry, type Calendar, type Entry,
} from '../core/model';
import { alertJobs } from './support/alerts';

const at = (stamp: string) => DateTime.fromISO(stamp, { zone: 'America/Sao_Paulo' });
const calendar: Calendar = { id: 'calendar', name: 'Agenda de teste', color: '#60a5fa', mode: 'silent', visible: true };
const event = { ...freshEntry('local', calendar.id, '2027-01-04'), title: 'Evento', zone: 'America/Sao_Paulo', startTime: '09:00', endTime: '10:00', endDay: '2027-01-04' };

it('exige modalidade presencial e inclusão explícita no cronograma', () => {
  const included = { ...event, includeInTimeline: true };
  expect(appearsInTimeline(event)).toBe(false);
  expect(appearsInTimeline({ ...included, mode: 'alarm' })).toBe(true);
  expect(appearsInTimeline({ ...included, meeting: 'https://meet.google.com/fixture' })).toBe(false);
  expect(appearsInTimeline({ ...included, attendance: 'inPerson', meeting: 'https://meet.google.com/fixture' })).toBe(true);
  expect(appearsInTimeline({ ...included, attendance: 'online' })).toBe(false);
  expect(appearsInTimeline({ ...included, kind: 'alarm', calendarId: null })).toBe(false);
  expect(appearsInTimeline({ ...event, icalParentId: included.id }, included)).toBe(true);
  expect(appearsInTimeline({ ...event, icalParentId: included.id, includeInTimeline: false }, included)).toBe(false);
  expect(legacyEntry({ ...event, kind: 'birthday', frequency: 'yearly' })).toMatchObject({ kind: 'event', frequency: 'yearly' });
});

it('can notify before ringing, and skipping only a ring keeps the event and notification', () => {
  const e = { ...event, mode: 'alarm' as const, notifyWithAlarm: true, alarmOffset: 0, offsets: [30], vibrate: false, snooze: 20 };
  const now = at('2027-01-04T07:00');
  expect(alertJobs([e], [calendar], now).map(job => [job.mode, DateTime.fromMillis(job.at, { zone: e.zone }).toFormat('HH:mm')])).toEqual([
    ['notification', '08:30'], ['alarm', '09:00'],
  ]);
  const skipped = { ...e, alarmSkipDay: '2027-01-04' };
  expect(alertJobs([skipped], [calendar], now).map(job => job.mode)).toEqual(['notification']);
  expect(occurrences(skipped, now, now.plus({ days: 1 }))).toHaveLength(1);
  expect(alertJobs([{ ...e, alarmEnabled: false }], [calendar], now).map(job => job.mode)).toEqual(['notification']);
});

it('classifica pelo despertador configurado, independentemente da modalidade e do cronograma', () => {
  const reminder = { ...event, includeInTimeline: false, attendance: 'online' as const };
  const inherited = { ...calendar, mode: 'alarm' as const };
  expect(hasAlarm(reminder, calendar)).toBe(false);
  expect(hasAlarm(reminder, inherited)).toBe(true);
  expect(hasAlarm({ ...reminder, mode: 'silent' }, inherited)).toBe(false);
  expect(hasAlarm({ ...reminder, mode: 'alarm', alarmEnabled: false }, calendar)).toBe(true);
});

it('alterna notificação e despertador separadamente sem reativar um despertador pausado', () => {
  const alarmCalendar = { ...calendar, mode: 'alarm' as const };
  const paused = { ...event, alarmEnabled: false, offsets: [15] };
  const both = changeEntryAlert(paused, alarmCalendar, 'notification', true);
  expect(entryAlerts(both, alarmCalendar)).toEqual({ alarm: true, notification: true });
  expect(both).toMatchObject({ alarmEnabled: false, alarmOffset: 15, offsets: [15] });
  const notification = changeEntryAlert(both, alarmCalendar, 'alarm', false);
  expect(entryAlerts(notification, alarmCalendar)).toEqual({ alarm: false, notification: true });
  const silent = changeEntryAlert(notification, alarmCalendar, 'notification', false);
  expect(entryAlerts(silent, alarmCalendar)).toEqual({ alarm: false, notification: false });
  const restarted = changeEntryAlert(silent, alarmCalendar, 'alarm', true);
  expect(restarted).toMatchObject({ alarmEnabled: true, alarmOffset: 15 });
  // Each alarm of the commitment, switched off or dismissed on its own in the alarm list, rings again too; a pause stays.
  const own = { ...newEventAlarm('um'), alarmEnabled: false, alarmSkipDay: '2035-03-06', alarmPause: { startDay: '2035-03-01', endDay: '2035-03-05' } };
  expect(changeEntryAlert({ ...silent, alarms: [own] }, alarmCalendar, 'alarm', true).alarms).toEqual([{ ...own, alarmEnabled: true, alarmSkipDay: '' }]);
});

it('permite horários independentes de dia inteiro e conserva o horário legado', () => {
  const e = { ...event, allDay: true, mode: 'alarm' as const, notifyWithAlarm: true, alarmTime: '09:00', notificationTime: '08:00', offsets: [15] };
  const scheduled = (record: typeof e) => alertJobs([record], [calendar], at('2027-01-04T06:00'))
    .map(job => [job.mode, DateTime.fromMillis(job.at, { zone: e.zone }).toFormat('HH:mm')]);
  expect(scheduled(e)).toEqual([['notification', '07:45'], ['alarm', '09:00']]);
  const { notificationTime: _time, ...legacy } = e;
  expect(alertJobs([legacy], [calendar], at('2027-01-04T06:00'))
    .map(job => [job.mode, DateTime.fromMillis(job.at, { zone: e.zone }).toFormat('HH:mm')])).toEqual([['notification', '08:45'], ['alarm', '09:00']]);
});

it('mantém disparos de registros migrados sem agenda', () => {
  const standalone = { ...event, id: 'standalone', calendarId: null, kind: 'alarm' as const };
  const commitment = { ...event, calendarId: null, mode: 'notification' as const };
  expect(hasAlarm(standalone)).toBe(true);
  expect(alertJobs([standalone, commitment], [], at('2027-01-04T07:00')).map(job => job.mode)).toEqual(['alarm', 'notification']);
});

it('pausa somente o despertador, com as datas opcionais e inclusivas no horário do disparo', () => {
  const scheduled: Entry = { ...event, mode: 'alarm', frequency: 'daily', alarmOffset: 180, notifyWithAlarm: true,
    startTime: '02:00', endTime: '03:00', offsets: [0] };
  const now = at('2027-01-03T20:00');
  const dates = (entry: Entry) => alertJobs([entry], [calendar], now).filter(job => job.mode === 'alarm')
    .slice(0, 3).map(job => DateTime.fromMillis(job.at, { zone: entry.zone }).toFormat('dd/MM HH:mm'));
  expect(dates({ ...scheduled, alarmPause: { startDay: '2027-01-04', endDay: '2027-01-05' } })).toEqual([
    '03/01 23:00', '06/01 23:00', '07/01 23:00',
  ]);
  expect(dates({ ...scheduled, alarmPause: { startDay: '2027-01-04' } })).toEqual(['03/01 23:00']);
  expect(dates({ ...scheduled, alarmPause: { endDay: '2027-01-04' } })).toEqual(['05/01 23:00', '06/01 23:00', '07/01 23:00']);
  expect(dates({ ...scheduled, alarmPause: {} })).toEqual([]);
  expect(alertJobs([{ ...scheduled, alarmPause: {} }], [calendar], now)[0]?.mode).toBe('notification');
  expect(validateEntry({ ...scheduled, alarmPause: { startDay: '2027-01-05', endDay: '2027-01-04' } })).toMatch(/fim/);
});

it('programa a retomada mesmo quando a pausa termina depois da janela normal', () => {
  const paused: Entry = { ...event, mode: 'alarm', frequency: 'daily', alarmPause: { endDay: '2027-09-10' } };
  const now = at('2027-01-04T07:00');
  const next = alertJobs([paused], [calendar], now).find(job => job.mode === 'alarm');
  expect(DateTime.fromMillis(next!.at, { zone: paused.zone }).toFormat('dd/MM HH:mm')).toBe('11/09 09:00');
  expect(nextAlarmTime(paused, now)).toBe(next?.at);
});

it('mantém pausas antigas e a prévia usa a antecedência também para alarmes avulsos', () => {
  const standalone: Entry = { ...event, kind: 'alarm', calendarId: null, mode: 'alarm', sound: 'silent', alarmOffset: 75,
    snooze: 125, skipDay: '2027-01-04', frequency: 'daily' };
  const now = at('2027-01-04T07:00');
  expect(alarmPauseFor(standalone)).toEqual({ startDay: '2027-01-04', endDay: '2027-01-04' });
  expect(alarmPauseFor({ ...standalone, alarmEnabled: false })).toEqual({});
  // Num compromisso, é só desligado: não diz "Pausado sem data de fim".
  expect(alarmPauseFor({ ...newEventAlarm('sair'), alarmEnabled: false })).toBeUndefined();
  const next = alertJobs([standalone], [], now)[0];
  expect(next).toMatchObject({ at: +at('2027-01-05T07:45'), mode: 'alarm', snooze: 125, sound: 'silent', vibrate: true });
  expect(nextAlarmTime(standalone, now, 90)).toBe(+at('2027-01-05T07:30'));
  expect(validateEntry({ ...standalone, snooze: maxSnooze + 1 })).toMatch(/soneca/);
});

it('programa despertadores do mesmo compromisso com títulos e avisos independentes', () => {
  const first = { ...newEventAlarm('first'), text: '  Sair de casa  ', ringMinutes: 3, snooze: 7 };
  const second = { ...newEventAlarm('second'), text: '   ', alarmOffset: 30 };
  const third = { ...newEventAlarm('third'), text: 'Pausado', alarmPause: {} };
  const e: Entry = { ...event, title: 'Dentista', mode: 'alarm', notifyWithAlarm: true, offsets: [10], alarms: [first, second, third] };
  const jobs = alertJobs([e], [calendar], at('2027-01-04T05:00'));
  expect(jobs.map(job => [
    job.mode, job.title, DateTime.fromMillis(job.at, { zone: e.zone }).toFormat('HH:mm'),
    job.alarmAt ? DateTime.fromMillis(job.alarmAt, { zone: e.zone }).toFormat('HH:mm') : null,
  ])).toEqual([
    ['notification', 'Sair de casa', '06:30', '08:30'],
    ['notification', 'Dentista', '06:30', '08:30'],
    ['alarm', 'Sair de casa', '08:30', null],
    ['alarm', 'Dentista', '08:30', null],
    ['notification', 'Dentista', '08:50', null],
  ]);
  expect(jobs.filter(job => job.mode === 'alarm')).toMatchObject([
    { title: 'Sair de casa', ringMinutes: 3, snooze: 7 },
    { title: 'Dentista', ringMinutes: 5, snooze: 10 },
  ]);
  expect(new Set(jobs.map(job => job.id)).size).toBe(5);
  expect(jobs[0].source).not.toBe(jobs[1].source);
  expect(alertJobs([{ ...e, alarms: [{ ...first, alarmNoticeOffset: null }] }], [calendar], at('2027-01-04T05:00')).map(job => job.alarmAt))
    .toEqual([undefined, undefined]);
});

it('dá 30 minutos e duas horas de aviso ao ativar um despertador novo, preservando o legado sem aviso', () => {
  const e = changeEntryAlert(event, calendar, 'alarm', true);
  expect(e).toMatchObject({ alarmOffset: 30, alarmNoticeOffset: 120 });
  const old = alertJobs([{ ...event, mode: 'alarm', alarmOffset: 0 }], [calendar], at('2027-01-04T05:00'));
  expect(old).toHaveLength(1);
  expect(old[0].at).toBe(+at('2027-01-04T09:00'));
});

it('usa cinco minutos em alarmes antigos e conserva o tempo de toque nas preferências locais', () => {
  const legacy: Entry = { ...event, kind: 'alarm', calendarId: null, mode: 'alarm', ringMinutes: undefined };
  const now = at('2027-01-04T05:00');
  expect(alertJobs([legacy], [], now)[0]).toMatchObject({ ringMinutes: 5 });
  expect(validateEntry(legacy)).toBeUndefined();
  expect(alertJobs([{ ...legacy, ringMinutes: 2 }], [], now)[0]).toMatchObject({ ringMinutes: 2 });
  expect(validateEntry({ ...legacy, ringMinutes: 0 })).toMatch(/tempo de toque/);
  expect(validateEntry({ ...legacy, ringMinutes: maxRingMinutes + 1 })).toMatch(/tempo de toque/);
  const alarm = { ...newEventAlarm('second'), ringMinutes: 11 };
  expect(localGoogleEventSettings({ ...event, ringMinutes: 6, alarms: [alarm] }))
    .toMatchObject({ ringMinutes: 6, alarms: [alarm] });
});

it('agenda despertadores avulsos no próximo horário escolhido sem cadastrar agenda', () => {
  const standalone: Entry = { ...event, kind: 'alarm', calendarId: null, mode: 'alarm', frequency: 'weekly', weekdays: [1, 4],
    alarmNoticeOffset: 120 };
  const now = at('2027-01-04T11:00');
  const repeating = scheduleStandaloneAlarm(standalone, now);
  expect(repeating).toMatchObject({ startDay: '2027-01-07', endDay: '2027-01-07', frequency: 'weekly', alarmOffset: 0 });
  const jobs = alertJobs([repeating], [], now);
  expect(jobs[0]).toMatchObject({ at: +at('2027-01-07T07:00'), alarmAt: +at('2027-01-07T09:00') });
  expect(jobs[1]).toMatchObject({ at: +at('2027-01-07T09:00'), mode: 'alarm' });
  expect(scheduleStandaloneAlarm({ ...standalone, frequency: 'none', weekdays: [] }, now).startDay).toBe('2027-01-05');
});

it('o despertador salvo com outra hora toca no próximo horário, e o que tem data marcada fica na data', () => {
  const now = at('2027-01-07T22:00');
  const alarm = (startDay: string, startTime: string, more: Partial<Entry> = {}): Entry =>
    ({ ...event, kind: 'alarm', calendarId: null, mode: 'alarm', frequency: 'none', weekdays: [], startDay, endDay: startDay, startTime, endTime: startTime, ...more });
  const saved = (original: Entry, change: Partial<Entry>, created = false) => { const { startDay, startTime, frequency } = alarmToSave({ ...original, ...change }, original, created, now); return [startDay, startTime, frequency]; };
  const tomorrow = alarm('2027-01-08', '07:00');
  expect(saved(tomorrow, { startTime: '23:00' })).toEqual(['2027-01-07', '23:00', 'none']);
  expect(saved(tomorrow, { startTime: '06:00' })).toEqual(['2027-01-08', '06:00', 'none']);
  // Set for a date by the Assistant or "1 h antes" of an event: another time, or a copy of it, keeps that date.
  const dated = alarm('2027-01-12', '09:00');
  expect(saved(dated, { startTime: '10:00' })).toEqual(['2027-01-12', '10:00', 'none']);
  expect(saved(dated, {}, true)).toEqual(['2027-01-12', '09:00', 'none']);
  expect(saved(dated, { title: 'Outro nome' })).toEqual(['2027-01-12', '09:00', 'none']);
  // Repeating, it starts from its next day; no longer repeating, or with the date past, from its next time.
  expect(saved(dated, { frequency: 'weekly', weekdays: [5] })).toEqual(['2027-01-08', '09:00', 'weekly']);
  expect(saved(alarm('2027-01-04', '07:00', { frequency: 'weekly', weekdays: [1] }), { frequency: 'none', weekdays: [] })).toEqual(['2027-01-08', '07:00', 'none']);
  expect(saved(alarm('2027-01-05', '07:00'), {})).toEqual(['2027-01-08', '07:00', 'none']);
});

it('seleciona o início e o fim da pausa no mesmo calendário', () => {
  const start = selectAlarmPauseDay({}, '2027-01-04');
  expect(start).toEqual({ startDay: '2027-01-04' });
  const range = selectAlarmPauseDay(start, '2027-02-05');
  expect(range).toEqual({ startDay: '2027-01-04', endDay: '2027-02-05' });
  expect(selectAlarmPauseDay(range, '2027-01-09')).toEqual({ startDay: '2027-01-09' });
  expect(selectAlarmPauseDay(start, '2027-01-02')).toEqual({ startDay: '2027-01-02' });
  expect(selectAlarmPauseDay(start, '2027-01-04')).toEqual({ startDay: '2027-01-04', endDay: '2027-01-04' });
  expect(selectAlarmPauseDay({ endDay: '2027-01-08' }, '2027-01-06')).toEqual({ startDay: '2027-01-06' });
});

it('usa o alerta padrão para despertadores salvos com o toque antigo de notificação', () => {
  const jobs = alertJobs([{ ...event, mode: 'alarm', sound: 'gentle' }], [calendar], at('2027-01-04T07:00'));
  expect(jobs[0]).toMatchObject({ mode: 'alarm', sound: 'default' });
});

it('moves the time of an imported recurring event and its exceptions without changing its rule', () => {
  const ics = `BEGIN:VCALENDAR
VERSION:2.0
X-WR-TIMEZONE:America/Sao_Paulo
BEGIN:VEVENT
UID:series
SUMMARY:Série
DTSTART;TZID=America/Sao_Paulo:20270104T090000
DTEND;TZID=America/Sao_Paulo:20270104T100000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=America/Sao_Paulo:20270111T090000
END:VEVENT
BEGIN:VEVENT
UID:series
SUMMARY:Ocorrência alterada
RECURRENCE-ID;TZID=America/Sao_Paulo:20270118T090000
DTSTART;TZID=America/Sao_Paulo:20270119T110000
DTEND;TZID=America/Sao_Paulo:20270119T120000
END:VEVENT
END:VCALENDAR`;
  const [calendar] = parseCalendarFile('pessoal.ics', new TextEncoder().encode(ics));
  const [original, child] = calendar.groups[0];
  const changed = editImportedTiming(original, { ...original, startTime: '10:00', endTime: '11:30' });
  const next = occurrences(changed, at('2027-01-04'), at('2027-02-01'));
  expect(next.map(o => o.start.toFormat('dd/MM HH:mm'))).toEqual(['04/01 10:00', '25/01 10:00']);
  expect(next[0].end.toFormat('HH:mm')).toBe('11:30');
  expect(moveException(child, original, changed)).toMatchObject({ startDay: '2027-01-19', startTime: '12:00' });
});
