import { expect, it } from 'vitest';
import { preferredOutOfOfficeCalendar } from '../core/googleCalendar/create';
import { canCreateIn, creationCalendars, preferredCreationCalendar, type Calendar } from '../core/model';
import { creationDefaults } from '../core/settings/creationDefaults';

const base: Calendar = { id: 'local', name: 'Pessoal', color: '#60a5fa', mode: 'silent', visible: true };
const holidays: Calendar = { ...base, id: 'holidays', name: 'Feriados no Brasil', googleSource: 'g:holidays', googleWritable: false };
const google: Calendar = { ...base, id: 'google', name: 'caio@gmail.com', googleSource: 'g:primary', googleWritable: true };
const imported: Calendar = { ...base, id: 'ics', name: 'Importada', imported: true };

it('só cria compromissos em agendas do Google com envio autorizado ou em agendas locais', () => {
  expect([base, holidays, google, imported].map(canCreateIn)).toEqual([true, false, true, false]);
  expect(creationCalendars([holidays, imported, google, base]).map(calendar => calendar.id)).toEqual(['google', 'local']);
});

it('começa pela agenda preferencial e, sem ela, pela primeira visível que recebe compromissos', () => {
  expect(preferredCreationCalendar([holidays, { ...google, visible: false }, base])?.id).toBe('local');
  expect(preferredCreationCalendar([holidays, google, { ...base, preferred: true }])?.id).toBe('local');
  expect(preferredCreationCalendar([holidays, imported])).toBeUndefined();
  // A preferred agenda that can no longer receive commitments is skipped.
  expect(preferredCreationCalendar([{ ...holidays, preferred: true }, google])?.id).toBe('google');
});

it('registra o Fora do escritório na agenda escolhida pelo usuário', () => {
  expect(preferredOutOfOfficeCalendar([base, { ...google, outOfOffice: true }])?.id).toBe('google');
});

it('novos compromissos notificam por padrão e só tocam como despertador quando escolhido', () => {
  expect(creationDefaults().event).toMatchObject({ notify: true, wake: false });
  expect(creationDefaults({ event: { notify: false, wake: true } }).event).toMatchObject({ notify: false, wake: true });
  expect(creationDefaults({ event: { notify: 'sim' as never } }).event.notify).toBe(true);
});
