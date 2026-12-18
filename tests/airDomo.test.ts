import { expect, it } from 'vitest';
import { panelAddress, samePanel } from '../src/airDomo/address';
import { brl, ownerCalendar, type PanelBookings, planBookings } from '../src/airDomo/reservations';
import type { Calendar, Entry } from '../src/model';
import { freshEntry } from '../src/model/entries';
import { builtInDefaults } from '../src/settings/creationDefaults';

it('aceita o endereço do painel só em https, com ou sem o https digitado', () => {
  expect(panelAddress(' macbook-domo.exemplo.ts.net ')).toBe('https://macbook-domo.exemplo.ts.net/');
  expect(panelAddress('https://macbook-domo.exemplo.ts.net/#welcome')).toBe('https://macbook-domo.exemplo.ts.net/');
  for (const wrong of ['', 'http://macbook-domo.exemplo.ts.net', 'https://user:senha@painel.ts.net', 'macbook', 'javascript:alert(1)']) expect(panelAddress(wrong)).toBeNull();
});

it('só as páginas do próprio painel abrem dentro do app', () => {
  const address = 'https://macbook-domo.exemplo.ts.net/';
  expect(samePanel(address, 'https://macbook-domo.exemplo.ts.net/?aviso=x#contact')).toBe(true);
  expect(samePanel(address, 'https://accounts.google.com/o/oauth2/v2/auth')).toBe(false);
  expect(samePanel(address, 'https://macbook-domo.exemplo.ts.net.outro.com/')).toBe(false);
});

it('planeja as reservas e bloqueios que faltam na agenda do dono, das 14:00 da entrada às 11:00 da saída, no Cronograma', () => {
  const dono: Calendar = { id: 'dono', name: 'Dono', color: '#000', mode: 'notification', visible: true, googleSource: 'g', googleWritable: true };
  const bookings: PanelBookings = {
    reservations: [
      { code: 'HMTESTE003', checkIn: '2027-01-12', checkOut: '2027-01-13', name: 'Hóspede Exemplo', phone: '+55 16 99999-1234', paidCents: 42300, payoutCents: 34596 },
      { code: 'HMJA', checkIn: '2026-12-21', checkOut: '2026-12-26', name: 'Fulana De Teste', phone: '+55 11 98888-0000', paidCents: 123456, payoutCents: 100000 },
      { code: 'HMBR', checkIn: '2027-01-24', checkOut: '2027-01-25', name: 'Bruno', phone: '+55 11 97777-0000', paidCents: 1000, payoutCents: 800 },
    ],
    blocks: [{ uid: 'b1', checkIn: '2026-12-18', checkOut: '2026-12-19', note: 'Beltrana Fictícia' }, { uid: 'b2', checkIn: '2027-01-13', checkOut: '2027-01-14', note: '' }],
    problems: [],
  };
  const existing = (change: Partial<Entry>) => ({ ...freshEntry('x', 'dono', '2026-12-21'), ...change });
  const agenda = [existing({ startDay: '2026-12-21', endDay: '2026-12-26', title: 'Fulana' }), existing({ startDay: '2027-02-01', endDay: '2027-02-02', description: 'Código Airbnb: HMBR' }),
    existing({ calendarId: 'outra', startDay: '2026-12-18', endDay: '2026-12-19' })];
  let id = 0;
  const plan = planBookings(bookings, dono, builtInDefaults, agenda, () => `n${++id}`);
  expect(plan.present).toEqual(['Fulana De Teste (Airbnb) · 21/12 a 26/12', 'Bruno (Airbnb) · 24/01 a 25/01']);
  expect(plan.create.map(({ entry }) => [entry.title, entry.calendarId, entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.includeInTimeline, entry.attendance])).toEqual([
    ['Beltrana Fictícia (Airbnb)', 'dono', '2026-12-18', '14:00', '2026-12-19', '11:00', true, 'inPerson'],
    ['Hóspede Exemplo (Airbnb)', 'dono', '2027-01-12', '14:00', '2027-01-13', '11:00', true, 'inPerson'],
    ['Bloqueio (Airbnb)', 'dono', '2027-01-13', '14:00', '2027-01-14', '11:00', true, 'inPerson'],
  ]);
  expect(plan.create[1]!.entry.description).toBe('Telefone: +55 16 99999-1234\nO hóspede pagou: R$ 423,00\nVocê recebe: R$ 345,96\nCódigo Airbnb: HMTESTE003');
  expect(brl(123456)).toBe('R$ 1.234,56');
  expect(ownerCalendar([{ ...dono, id: 'outra', name: 'Pessoal' }, dono], '')?.id).toBe('dono');
});
