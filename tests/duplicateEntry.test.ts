import { expect, it } from 'vitest';
import { duplicateEntry } from '../src/editor/duplicateEntry';
import { eventAlarms, freshEntry, newEventAlarm, type Entry } from '../src/model';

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

it('duplica os despertadores sem o dia dispensado no original', () => {
  const skipped = { alarmSkipDay: '2027-01-08' };
  const alarms = [newEventAlarm('primeiro', { ...skipped, alarmOffset: 60 }), newEventAlarm('segundo', { alarmOffset: 30 })];
  const copy = duplicateEntry(event({ mode: 'alarm', alarms }), 'copia');
  expect(copy.alarms).toEqual(alarms.map(alarm => ({ ...alarm, alarmSkipDay: '' })));
  // Um compromisso antigo guarda o despertador no próprio registro.
  expect(eventAlarms(duplicateEntry(event({ mode: 'alarm', ...skipped }), 'copia'))[0].alarmSkipDay).toBe('');
});
