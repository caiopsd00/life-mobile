import { expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { copyToSave, duplicateEntry } from '../core/editor/duplicateEntry';
import { eventAlarms, freshEntry, newEventAlarm, occurrences, validateEntry, type Entry } from '../core/model';
import { occurrenceDraft, planRecurringChange, recurringOccurrence } from '../core/model/recurringEvents';

const event = (data: Partial<Entry>): Entry => ({ ...freshEntry('original', 'agenda', '2027-01-08'), title: 'Reunião', startTime: '10:00', endTime: '11:00', ...data });

it('duplica um evento do Google como um novo, com a mesma repetição e os convidados, sem o vínculo com o original', () => {
  const copy = duplicateEntry(event({
    googleSource: 'google:abc', googleEventId: 'abc', icalSeries: true, completed: ['2027-01-08'],
    icalSchedule: 'BEGIN:VEVENT\nDTSTART:20270108T100000\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEND:VEVENT',
    googleDetails: { attendees: [{ email: 'eu@exemplo.com', self: true }, { email: 'ana@exemplo.com' }], reminders: [], usesDefaultReminders: true, color: '#7986cb' },
  }), 'copia');
  expect(copy).toMatchObject({ id: 'copia', title: 'Reunião', calendarId: 'agenda', startDay: '2027-01-08', frequency: 'weekly', weekdays: [5],
    guests: 'ana@exemplo.com', color: '#7986cb', completed: [] });
  expect([copy.googleSource, copy.googleEventId, copy.googleDetails, copy.icalSchedule, copy.icalSeries]).toEqual([undefined, undefined, undefined, undefined, undefined]);
});

it('a cópia de um evento já finalizado do Google nasce por fazer e com as mesmas opções dos convidados, também as mudadas no editor', () => {
  const original = event({ status: 'done', googleSource: 'google:abc', googleEventId: 'abc', googleDetails: {
    attendees: [{ email: 'ana@exemplo.com' }, { email: 'bia@exemplo.com', optional: true }], guestsCanModify: true, guestsCanSeeOtherGuests: false,
    reminders: [{ method: 'popup', minutes: 10 }, { method: 'email', minutes: 60 }], usesDefaultReminders: false } });
  expect(duplicateEntry(original, 'copia')).toMatchObject({ status: undefined, guests: 'ana@exemplo.com, bia@exemplo.com', optionalGuests: ['bia@exemplo.com'],
    guestPermissions: { modify: true, invite: true, seeList: false }, emailReminders: [60] });
  const edited = { optionalGuests: [], guestPermissions: { modify: false, invite: false, seeList: true }, emailReminders: [30] };
  expect(duplicateEntry({ ...original, ...edited }, 'copia')).toMatchObject(edited);
});

it('duplica uma ocorrência separada da série como um compromisso único na data dela', () => {
  const copy = duplicateEntry(event({ icalParentId: 'serie', startDay: '2027-01-15', endDay: '2027-01-15', frequency: 'weekly', weekdays: [5] }), 'copia');
  expect(copy).toMatchObject({ startDay: '2027-01-15', frequency: 'none', weekdays: [], icalParentId: undefined });
});

it('a cópia de uma série encerrada diz o fim dela, e o que saiu da série continua fora também em outro horário', () => {
  const change = (series: Entry, day: string, scope: 'this' | 'following') =>
    planRecurringChange({ series, original: series, occurrence: recurringOccurrence(series, day), scope }, []).updates[0]!;
  const series = change(change(event({ frequency: 'weekly', weekdays: [5] }), '2027-01-22', 'this'), '2027-02-12', 'following');
  const copy = duplicateEntry(occurrenceDraft(series, recurringOccurrence(series, '2027-01-15')), 'copia');
  const saved = (fields: Partial<Entry>) => {
    const entry = copyToSave(copy, { ...copy, ...fields });
    return occurrences(entry, DateTime.fromISO('2027-01-01', { zone: entry.zone }), DateTime.fromISO('2027-03-01', { zone: entry.zone }))
      .map(({ start }) => start.toFormat('dd/MM HH:mm'));
  };
  expect(copy).toMatchObject({ startDay: '2027-01-15', until: '2027-02-11' });
  expect(saved({})).toEqual(['15/01 10:00', '29/01 10:00', '05/02 10:00']);
  expect(saved({ startTime: '15:00', endTime: '16:00' })).toEqual(['15/01 15:00', '29/01 15:00', '05/02 15:00']);
  expect(saved({ allDay: true })).toEqual(['15/01 00:00', '29/01 00:00', '05/02 00:00']);
  // A repetition chosen for the copy has all its days, and a copy that starts after the end is not saved without a word.
  expect(saved({ weekdays: [4, 5] }).slice(0, 4)).toEqual(['15/01 10:00', '21/01 10:00', '22/01 10:00', '28/01 10:00']);
  expect(validateEntry({ ...copy, startDay: '2027-02-19', endDay: '2027-02-19' })).toBe('A repetição precisa terminar na data inicial ou depois dela.');
  expect(saved({ startDay: '2027-02-19', endDay: '2027-02-19', until: '' })).toEqual(['19/02 10:00', '26/02 10:00']);
});

it('o que saiu da série continua fora da cópia, também a de uma série do Google e a levada para outro dia', () => {
  const days = (series: Entry, fields: Partial<Entry> = {}) => {
    const copy = duplicateEntry(series, 'copia');
    const entry = copyToSave(copy, { ...copy, ...fields });
    return occurrences(entry, DateTime.fromISO('2027-01-01', { zone: entry.zone }), DateTime.fromISO('2027-06-01', { zone: entry.zone })).slice(0, 3).map(({ start }) => start.toFormat('dd/MM'));
  };
  const without = (day: string, data: Partial<Entry>) => {
    const series = event(data);
    return planRecurringChange({ series, original: series, occurrence: recurringOccurrence(series, day), scope: 'this' }, []).updates[0]!;
  };
  const google = event({ icalSeries: true, icalSchedule: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:20270108T100000\nRRULE:FREQ=WEEKLY;BYDAY=FR\nEXDATE:20270115T100000\nEND:VEVENT\nEND:VCALENDAR' });
  expect(days(google)).toEqual(['08/01', '22/01', '29/01']);
  const saturday = { startDay: '2027-01-09', endDay: '2027-01-09' };
  expect(days(without('2027-01-15', { frequency: 'weekly' }), saturday)).toEqual(['09/01', '23/01', '30/01']);
  // Begun on the day that was out, or on the one it goes to, the copy has the day chosen for it.
  expect(days(google, { startDay: '2027-01-15', endDay: '2027-01-15' })).toEqual(['15/01', '22/01', '29/01']);
  expect(days(without('2027-01-15', { frequency: 'weekly' }), { startDay: '2027-01-16', endDay: '2027-01-16' })).toEqual(['16/01', '23/01', '30/01']);
  expect(days(without('2027-02-08', { frequency: 'monthly' }), saturday)).toEqual(['09/01', '09/03', '09/04']);
  expect(days(without('2027-02-12', { frequency: 'monthly', monthlyWeek: 2 }), saturday)).toEqual(['09/01', '13/03', '10/04']);
});

it('duplica os despertadores sem o dia dispensado no original', () => {
  const skipped = { alarmSkipDay: '2027-01-08' };
  const alarms = [newEventAlarm('primeiro', { ...skipped, alarmOffset: 60 }), newEventAlarm('segundo', { alarmOffset: 30 })];
  const copy = duplicateEntry(event({ mode: 'alarm', alarms }), 'copia');
  expect(copy.alarms).toEqual(alarms.map(alarm => ({ ...alarm, alarmSkipDay: '' })));
  // Um compromisso antigo guarda o despertador no próprio registro.
  expect(eventAlarms(duplicateEntry(event({ mode: 'alarm', ...skipped }), 'copia'))[0].alarmSkipDay).toBe('');
});
