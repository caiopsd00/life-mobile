import { DateTime } from 'luxon';
import { expect, it } from 'vitest';
import { canDuplicate, changedByUser, changeRule, changeStart, leavesLife, momentText, onChosenDay, putOffText, startingScope, statusOrAlarms, switchAllDay } from '../core/editor/decisions';
import { otherZoneText } from '../src/editor/eventZone';
import { mergedGoogleEdit } from '../core/googleCalendar/update';
import { type Calendar, type Entry, type EventAlarm, freshEntry, newEventAlarm } from '../core/model';

const meeting: Entry = { ...freshEntry('reuniao', 'trabalho', '2035-03-06'), title: 'Reunião', startTime: '10:00', endDay: '2035-03-06', endTime: '11:00', offsets: [10], googleSource: 'eu@exemplo.com',
  googleDetails: { attendees: ['ana', 'bia'].map(name => ({ email: `${name}@exemplo.com` })), reminders: [], usesDefaultReminders: false } };

it('com o editor aberto, mostra o que mudou no Google e guarda só o que a pessoa mexeu', () => {
  const now: Entry = { ...meeting, title: 'Reunião geral', startDay: '2035-03-07', endDay: '2035-03-07',
    googleDetails: { attendees: ['ana', 'bia', 'duda'].map(name => ({ email: `${name}@exemplo.com` })), reminders: [], usesDefaultReminders: false } };
  // Bia is taken out and Caio comes in; who came in through Google stays.
  const edited: Entry = { ...meeting, location: 'Sala 2', googleGuests: 'ana@exemplo.com, caio@exemplo.com' };
  expect(mergedGoogleEdit(now, meeting, edited)).toEqual({ ...now, location: 'Sala 2', googleGuests: 'ana@exemplo.com, duda@exemplo.com, caio@exemplo.com' });
  // A date and a time are one choice: the hour picked for the 6th does not go to the 7th.
  expect(mergedGoogleEdit(now, meeting, { ...meeting, startTime: '15:00', endTime: '16:00' }))
    .toEqual({ ...now, startDay: '2035-03-06', endDay: '2035-03-06', startTime: '15:00', endTime: '16:00' });
  expect(mergedGoogleEdit(now, meeting, meeting)).toBe(now);
});

it('junta os despertadores um a um: o que mudou aqui fica, e o outro segue como está agora', () => {
  const alarm = (id: string, snooze: number) => ({ ...newEventAlarm(id), snooze });
  const shown: Entry = { ...meeting, mode: 'alarm', alarms: [alarm('a', 20), alarm('b', 5)] };
  const edited = { ...shown, alarms: [alarm('a', 20), alarm('b', 15)] };
  const merged = (now: EventAlarm[], to: Entry = edited) => mergedGoogleEdit({ ...shown, alarms: now }, shown, to).alarms!.map(({ id, snooze }) => `${id} ${snooze}`);
  // The change to the first one is undone, or the first one goes away and another comes, while the second is being edited.
  expect(merged([alarm('a', 5), alarm('b', 5)])).toEqual(['a 5', 'b 15']);
  expect(merged([alarm('b', 5), alarm('c', 10)])).toEqual(['b 15', 'c 10']);
  // Deleted here, or created here.
  expect(merged([alarm('a', 5), alarm('b', 5)], { ...shown, alarms: [alarm('a', 20), alarm('d', 10)] })).toEqual(['a 5', 'd 10']);
});

it('não conta como mudança o nome do convidado que chega sozinho', () => {
  expect(changedByUser({ ...meeting, guestContacts: [{ email: 'ana@exemplo.com', name: 'Ana' }] }, meeting)).toBe(false);
  expect(changedByUser({ ...meeting, googleGuests: '' }, meeting)).toBe(true);
});

it('reconhece a mudança só do status ou dos despertadores, que tem Desfazer também numa série', () => {
  const opened = { ...freshEntry('aula', 'agenda', '2027-01-08'), title: 'Aula' };
  const saved = { ...opened, title: 'Aula', status: 'done' as const };
  expect(statusOrAlarms({ ...opened, status: 'done', guestContacts: [] }, opened, saved)).toEqual({ status: 'done' });
  expect(statusOrAlarms({ ...opened, status: 'done', title: 'Outra' }, opened, saved)).toBeUndefined();
  expect(statusOrAlarms({ ...opened }, opened, saved)).toBeUndefined();
});

it('devolve as notificações quando Dia inteiro é ligado sem querer, mas não as que mudaram depois', () => {
  // Ten minutes before the event becomes, for a whole day, ten to nine of the day before.
  const visit: Entry = { ...freshEntry('visita', 'trabalho', '2035-03-06'), offsets: [10], notificationTime: '09:00' };
  const google = { counted: true, minutes: 30 };
  const on = switchAllDay(visit, true, google, { timed: true });
  expect(on.entry).toEqual({ ...visit, allDay: true, offsets: [1450] });
  expect(switchAllDay(on.entry, false, google, on.memory).entry).toEqual(visit);
  expect(switchAllDay({ ...on.entry, offsets: [1440] }, false, google, on.memory).entry.offsets).toEqual([1440]);
  expect(switchAllDay(visit, true, { ...google, counted: false }, { timed: true }).entry).toEqual({ ...visit, allDay: true });
});

it('dá a próxima hora cheia, com a duração padrão, ao dia inteiro que ganha hora, e volta atrás sem deixar nada mudado', () => {
  const trip: Entry = { ...freshEntry('viagem', 'trabalho', '2035-03-06'), allDay: true, startTime: '00:00', endTime: '00:00', zone: 'America/Sao_Paulo', offsets: [900] };
  const at = (time: string) => ({ counted: true, minutes: 30, now: DateTime.fromISO(`2035-03-01T${time}`, { zone: 'America/Sao_Paulo' }) });
  const off = switchAllDay(trip, false, at('14:20'), { timed: false });
  expect(off.entry).toEqual({ ...trip, allDay: false, startTime: '15:00', endTime: '15:30' });
  expect(switchAllDay(off.entry, true, at('14:21'), off.memory).entry).toEqual(trip);
  // Past midnight, and over the days it has.
  expect(switchAllDay({ ...trip, endDay: '2035-03-08' }, false, { ...at('22:20'), minutes: 90 }, { timed: false }).entry)
    .toMatchObject({ startDay: '2035-03-06', startTime: '23:00', endDay: '2035-03-09', endTime: '00:30' });
  // A time chosen here is not taken for another suggestion.
  const chosen = { ...off.entry, startTime: '08:00', endTime: '09:00' };
  const again = switchAllDay(chosen, true, at('14:22'), off.memory);
  expect(switchAllDay(again.entry, false, at('14:23'), again.memory).entry).toEqual(chosen);
});

it('começa a pergunta "quais eventos" por uma opção que aceita a mudança', () => {
  const asked = { occurrence: true, movesAgenda: false, changesRepeat: false, wholeSeriesOnly: false, organizes: true };
  expect(startingScope(asked)).toBe('this');
  expect(startingScope({ ...asked, changesRepeat: true })).toBe('following');
  for (const only of [{ changesRepeat: true, organizes: false }, { movesAgenda: true }, { wholeSeriesOnly: true }, { occurrence: false }]) {
    expect(startingScope({ ...asked, ...only })).toBe('all');
  }
});

it('manda ao Google só o compromisso do Life que foi para uma agenda do Google', () => {
  const google: Calendar = { id: 'trabalho', name: 'Trabalho', color: '#60a5fa', mode: 'silent', visible: true, googleSource: 'eu@exemplo.com' };
  const local = freshEntry('dentista', 'casa', '2035-03-06');
  expect(leavesLife(local, google)).toBe(true);
  expect(leavesLife(local, { ...google, googleSource: undefined })).toBe(false);
  for (const own of [{ googleSource: 'eu@exemplo.com' }, { googlePending: { attempted: false, problem: null } }, { kind: 'alarm' as const }]) expect(leavesLife({ ...local, ...own }, google)).toBe(false);
});

it('diz quando é o compromisso que não muda no Life', () => {
  expect(momentText(meeting)).toBe('06/03/2035 · 10:00–11:00');
  expect(momentText({ ...meeting, endDay: '2035-03-08' })).toBe('06/03/2035, 10:00 – 08/03/2035, 11:00');
  expect(momentText({ ...meeting, allDay: true })).toBe('06/03/2035 · Dia inteiro');
  expect(momentText({ ...meeting, allDay: true, endDay: '2035-03-08' })).toBe('06/03/2035 a 08/03/2035 · Dia inteiro');
});

it('diz a cidade e a hora daqui quando o compromisso é de outro fuso, e nada quando os relógios marcam o mesmo', () => {
  const here = 'America/Sao_Paulo';
  const moment = { startDay: '2027-01-08', endDay: '2027-01-08', startTime: '10:00', endTime: '11:00', zone: 'America/New_York', allDay: false };
  expect(otherZoneText(moment, here)).toBe('Horário de Nova York · aqui, 12:00–13:00');
  // Night there is already the next day here.
  expect(otherZoneText({ ...moment, startTime: '22:30', endTime: '23:30' }, here)).toBe('Horário de Nova York · aqui, 09/01, 00:30–01:30');
  expect(otherZoneText({ ...moment, startTime: '21:30', endTime: '22:30' }, here)).toBe('Horário de Nova York · aqui, 23:30 – 09/01, 00:30');
  expect(otherZoneText({ ...moment, zone: 'America/Porto_Velho' }, here)).toBe('Horário de Porto Velho · aqui, 11:00–12:00');
  expect(otherZoneText({ ...moment, zone: 'UTC' }, here)).toBe('Horário universal · aqui, 07:00–08:00');
  for (const same of [{ zone: here }, { zone: 'America/Bahia' }, { allDay: true }, { startTime: '' }]) expect(otherZoneText({ ...moment, ...same }, here)).toBeUndefined();
});

it('leva o início ao próximo dia que cabe na repetição por dia da semana, e diz para onde foi', () => {
  const end = { interval: 1, until: '', count: undefined, monthlyWeek: undefined };
  const workdays = { ...end, frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5] };
  // From a Saturday night into Sunday.
  const party: Entry = { ...freshEntry('festa', 'agenda', '2027-01-09'), startDay: '2027-01-09', endDay: '2027-01-10', startTime: '22:00', endTime: '01:00' };
  const { entry, putOff } = changeRule(party, workdays);
  expect(entry).toEqual({ ...party, ...workdays, startDay: '2027-01-11', endDay: '2027-01-12' });
  expect(putOffText(putOff!)).toBe('O dia foi para segunda-feira, 11/01, para caber na repetição.');
  // Another choice starts from the day that was picked, not from where the first one took it.
  expect(changeRule(entry, { ...end, frequency: 'weekly', weekdays: [6, 7] }, putOff)).toEqual({ entry: { ...party, ...end, frequency: 'weekly', weekdays: [6, 7] } });
  expect(changeRule(entry, { ...end, frequency: 'none', weekdays: [] }, putOff).entry.startDay).toBe('2027-01-09');
  // "Todo mês no dia 11" was read with the 11th on the screen.
  expect(changeRule(entry, { ...end, frequency: 'monthly', weekdays: [] }, putOff)).toEqual({ entry: { ...entry, ...end, frequency: 'monthly', weekdays: [] } });
  expect(onChosenDay(entry, putOff)).toEqual({ ...party, ...workdays });

  expect(changeStart({ ...entry, weekdays: [1, 3] }, '2027-01-12')).toMatchObject({ entry: { startDay: '2027-01-13', endDay: '2027-01-14', weekdays: [1, 3] }, putOff: { from: '2027-01-12' } });
  expect(changeStart({ ...entry, weekdays: [1] }, '2027-01-12')).toEqual({ entry: { ...entry, weekdays: [2], startDay: '2027-01-12', endDay: '2027-01-13' } });
});

it('não duplica um feriado nem o que está em outra agenda só de leitura', () => {
  const agenda = (fields: Partial<Calendar> = {}): Calendar => ({ id: 'agenda', name: 'Agenda', color: '#60a5fa', mode: 'silent', visible: true, ...fields });
  const holidays = agenda({ googleSource: 'pt.brazilian#holiday@group.v.calendar.google.com', googleWritable: false });
  expect([holidays, agenda({ imported: true })].map(item => canDuplicate(meeting, item))).toEqual([false, false]);
  expect([undefined, agenda(), agenda({ googleSource: 'eu@exemplo.com', googleWritable: true })].map(item => canDuplicate(meeting, item))).toEqual([true, true, true]);
});
