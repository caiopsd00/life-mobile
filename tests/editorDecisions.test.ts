import { expect, it } from 'vitest';
import { changedByUser, leavesLife, momentText, startingScope, statusOrAlarms, switchAllDay } from '../src/editor/decisions';
import { mergedGoogleEdit } from '../src/googleCalendar/update';
import { type Calendar, type Entry, freshEntry } from '../src/model';

const meeting: Entry = { ...freshEntry('reuniao', 'trabalho', '2035-03-06'), title: 'Reunião', startTime: '10:00', endTime: '11:00', offsets: [10], googleSource: 'eu@exemplo.com',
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
  const on = switchAllDay(visit, true, true);
  expect(on.entry).toEqual({ ...visit, allDay: true, offsets: [1450] });
  expect(switchAllDay(on.entry, false, true, on.kept).entry).toEqual(visit);
  expect(switchAllDay({ ...on.entry, offsets: [1440] }, false, true, on.kept).entry.offsets).toEqual([1440]);
  expect(switchAllDay(visit, true, false)).toEqual({ entry: { ...visit, allDay: true } });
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
