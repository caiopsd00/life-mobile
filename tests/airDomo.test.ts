import { expect, it } from 'vitest';
import { isPanelArea, panelPage } from '../src/airDomo/areas';
import { panelAddress, samePanel } from '../src/airDomo/address';
import { panelFileRequest } from '../src/airDomo/panelFileRequest';
import { bookingsAsChanges, brl, decorationCode, domoCalendar, type PanelBookings, type PanelChange, planChanges, planDecorations, planLeft } from '../src/airDomo/reservations';
import type { Calendar, Entry } from '../src/model';
import { entryAlerts, freshEntry } from '../src/model/entries';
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

const domo: Calendar = { id: 'domo', name: 'Domo Recanto X', color: '#000', mode: 'notification', visible: true, googleSource: 'g', googleWritable: true };
const existing = (change: Partial<Entry>) => ({ ...freshEntry('x', 'domo', '2026-12-21'), ...change });

it('cada item do menu abre a sua parte do painel, e só partes conhecidas trocam o título', () => {
  expect(panelPage('https://servidor.exemplo.ts.net/', 'finance')).toBe('https://servidor.exemplo.ts.net/?menu=app#money');
  expect(samePanel('https://servidor.exemplo.ts.net/', panelPage('https://servidor.exemplo.ts.net/', 'linkedin'))).toBe(true);
  expect(['flow', 'toString', undefined].map(isPanelArea)).toEqual([true, false, false]);
});

it('planeja as reservas e bloqueios que faltam na agenda do domo, das 14:00 da entrada às 11:00 da saída, no Cronograma', () => {
  const bookings: PanelBookings = {
    reservations: [
      { code: 'HMTESTE003', checkIn: '2027-01-12', checkOut: '2027-01-13', name: 'Hóspede Exemplo', phone: '+55 16 99999-1234', paidCents: 42300, payoutCents: 34596 },
      { code: 'HMJA', checkIn: '2027-05-03', checkOut: '2027-05-08', name: 'Fulana De Teste', phone: '+55 11 98888-0000', paidCents: 123456, payoutCents: 100000 },
      { code: 'HMBR', checkIn: '2027-01-24', checkOut: '2027-01-25', name: 'Bruno', phone: '+55 11 97777-0000', paidCents: 1000, payoutCents: 800 },
    ],
    blocks: [{ uid: 'b1', checkIn: '2027-01-05', checkOut: '2027-01-06', note: 'Beltrana Fictícia' }, { uid: 'b2', checkIn: '2027-01-13', checkOut: '2027-01-14', note: '' }],
    problems: [],
  };
  const agenda = [existing({ id: 'fulana', startDay: '2027-05-03', endDay: '2027-05-08', title: 'Fulana' }), existing({ id: 'bruno', startDay: '2027-02-01', endDay: '2027-02-02', description: 'Código Airbnb: HMBR' }),
    existing({ id: 'outra', calendarId: 'outra', startDay: '2027-01-05', endDay: '2027-01-06' })];
  let id = 0;
  const plan = planChanges(bookingsAsChanges(bookings), domo, builtInDefaults, agenda, () => `n${++id}`);
  expect(plan.present.map(item => item.label)).toEqual(['Fulana De Teste (Airbnb) · 03/05 a 08/05', 'Bruno (Airbnb) · 24/01 a 25/01']);
  expect(plan.create.map(({ entry }) => [entry.title, entry.calendarId, entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.includeInTimeline, entry.attendance])).toEqual([
    ['Beltrana Fictícia (Bloqueio)', 'domo', '2027-01-05', '14:00', '2027-01-06', '11:00', true, 'inPerson'],
    ['Hóspede Exemplo (Airbnb)', 'domo', '2027-01-12', '14:00', '2027-01-13', '11:00', true, 'inPerson'],
    ['Bloqueio', 'domo', '2027-01-13', '14:00', '2027-01-14', '11:00', true, 'inPerson'],
  ]);
  expect(plan.create[1]!.entry.description).toBe('Telefone: +55 16 99999-1234\nO hóspede pagou: R$ 423,00\nVocê recebe: R$ 345,96\nCódigo Airbnb: HMTESTE003');
  // The check-in is at 14:00 of the domo, wherever the phone is.
  expect(plan.create.map(({ entry }) => entry.zone)).toEqual(Array(3).fill('America/Sao_Paulo'));
  expect(brl(123456)).toBe('R$ 1.234,56');
  const personal = { ...domo, id: 'pessoal', name: 'Pessoal' };
  expect(domoCalendar([personal, domo], '')?.id).toBe('domo');
  expect(domoCalendar([personal, domo, { ...domo, id: 'outro', name: 'Domo antigo' }], '')).toBeUndefined();
  expect(domoCalendar([personal, domo], 'pessoal')?.id).toBe('pessoal');
});

it('ajusta a alterada, marca a cancelada com o valor que ficou e a tira do Cronograma, e acha o bloqueio pelos dias, mesmo com o título antigo', () => {
  const guest = { name: 'Ana Lima', phone: '+55 11 97777-5678', paidCents: 0, payoutCents: 0 };
  const changes: PanelChange[] = [
    { action: 'changed', kind: 'reservation', key: 'HMANA', checkIn: '2027-03-22', checkOut: '2027-03-24', title: 'Ana Lima (Airbnb)', before: { checkIn: '2027-03-21', checkOut: '2027-03-22', title: 'Ana Lima (Airbnb)' }, guest },
    { action: 'cancelled', kind: 'reservation', key: 'HMMARIA', checkIn: '2027-01-05', checkOut: '2027-01-07', title: 'Maria (Airbnb) (Cancelada) (Reembolsada)', before: { checkIn: '2027-01-05', checkOut: '2027-01-07', title: 'Maria (Airbnb)' }, guest },
    { action: 'changed', kind: 'block', key: 'b1', checkIn: '2027-05-06', checkOut: '2027-05-08', title: 'Beltrana Fictícia (Bloqueio)', before: { checkIn: '2027-05-06', checkOut: '2027-05-08', title: 'Bloqueio' } },
    { action: 'cancelled', kind: 'reservation', key: 'HMSUMIU', checkIn: '2027-01-02', checkOut: '2027-01-03', title: 'Sumiu (Airbnb) (Cancelada)', before: { checkIn: '2027-01-02', checkOut: '2027-01-03', title: 'Sumiu (Airbnb)' } },
  ];
  const agenda = [
    existing({ id: 'ana', startDay: '2027-03-21', endDay: '2027-03-22', title: 'Ana Lima (Airbnb)', description: 'Código Airbnb: HMANA' }),
    existing({ id: 'maria', startDay: '2027-01-05', endDay: '2027-01-07', title: 'Maria (Airbnb)', description: 'Telefone: x\nO hóspede pagou: R$ 423,00\nVocê recebe: R$ 345,96\nCódigo Airbnb: HMMARIA\nChega tarde' }),
    existing({ id: 'beltrana', startDay: '2027-05-06', endDay: '2027-05-08', title: 'Beltrana Fictícia (Airbnb)' }),
  ].map(entry => ({ ...entry, includeInTimeline: true }));
  const plan = planChanges(changes, domo, builtInDefaults, agenda, () => 'novo');
  expect(plan.create).toEqual([]);
  expect(plan.update.map(({ original, entry }) => [original.id, entry.title, entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.includeInTimeline])).toEqual([
    ['ana', 'Ana Lima (Airbnb)', '2027-03-22', '14:00', '2027-03-24', '11:00', true],
    ['maria', 'Maria (Airbnb) (Cancelada) (Reembolsada)', '2027-01-05', '14:00', '2027-01-07', '11:00', false],
    ['beltrana', 'Beltrana Fictícia (Bloqueio)', '2027-05-06', '14:00', '2027-05-08', '11:00', true],
  ]);
  expect(plan.update[1]!.entry.description).toBe('Telefone: x\nO hóspede pagou: R$ 0,00\nVocê recebe: R$ 0,00\nCódigo Airbnb: HMMARIA\nChega tarde');
  expect(plan.update[0]!.label).toBe('Ana Lima (Airbnb) · 22/03 a 24/03 (antes 21/03 a 22/03)');
  expect(plan.present).toEqual([{ key: 'HMSUMIU', label: 'Sumiu (Airbnb) (Cancelada) · 02/01 a 03/01 (não estava na agenda)' }]);
});

it('tira da agenda só a reserva cancelada e toda reembolsada, sem confundir com a decoração do mesmo hóspede, que fica', () => {
  const cancelled = (key: string, refunded?: boolean): PanelChange => ({ action: 'cancelled', kind: 'reservation', key, checkIn: '2027-01-12', checkOut: '2027-01-14', title: `${key} (Cancelada)`,
    before: { checkIn: '2027-01-12', checkOut: '2027-01-14', title: key }, guest: { name: key, phone: '', paidCents: 0, payoutCents: 0 }, refunded });
  const days = { startDay: '2027-01-12', endDay: '2027-01-14' };
  // The decoration comes first in the agenda, and its description also has the code of the reservation.
  const decoration = existing({ id: 'decoracao', startDay: '2027-01-12', endDay: '2027-01-12', title: 'Decoração R$100 (Ana)', description: 'Decoração de R$100\nDecoração do Código Airbnb: HMANA' });
  const agenda = [decoration, existing({ id: 'ana', ...days, description: 'Código Airbnb: HMANA' }), existing({ id: 'bia', ...days, description: 'Código Airbnb: HMBIA' }), existing({ id: 'dani', ...days, description: 'Código Airbnb: HMDANI' })];
  // HMBIA was kept or refunded in part; of HMDANI the panel could not read the money; HMDUDA is no longer in the agenda.
  const plan = planChanges([cancelled('HMANA', true), cancelled('HMBIA', false), cancelled('HMDANI'), cancelled('HMDUDA', true)], domo, builtInDefaults, agenda, () => 'novo');
  expect(plan.remove.map(({ key, label, entry }) => [key, label, entry.id])).toEqual([['HMANA', 'HMANA (Cancelada) · 12/01 a 14/01. A decoração continua na agenda.', 'ana']]);
  expect(plan.update.map(({ original }) => original.id)).toEqual(['bia', 'dani']);
  expect([plan.create, plan.present.map(item => item.key)]).toEqual([[], ['HMDUDA']]);
  expect(planDecorations(plan, [], domo, builtInDefaults, agenda, () => 'novo').remove).toEqual(plan.remove);
  // A change of dates moves the stay, never the decoration.
  const moved = planChanges([{ ...cancelled('HMANA'), action: 'changed', checkOut: '2027-01-15' }], domo, builtInDefaults, agenda, () => 'novo');
  expect(moved.update.map(({ original, entry }) => [original.id, entry.endDay])).toEqual([['ana', '2027-01-15']]);
  expect([decoration, agenda[1]!].map(decorationCode)).toEqual(['HMANA', undefined]);
});

it('os mesmos dias não são a mesma reserva: a nova entra mesmo onde outra foi cancelada, saiu agora ou era um bloqueio', () => {
  const guest = { name: 'x', phone: '', paidCents: 50000, payoutCents: 40000 };
  const item = (action: PanelChange['action'], kind: PanelChange['kind'], key: string, title: string, days: [string, string], more: Partial<PanelChange> = {}): PanelChange =>
    ({ action, kind, key, title, checkIn: days[0], checkOut: days[1], ...(kind === 'reservation' ? { guest } : {}), ...(action === 'new' ? {} : { before: { checkIn: days[0], checkOut: days[1], title } }), ...more });
  const [first, second, third, fourth]: [string, string][] = [['2027-01-12', '2027-01-13'], ['2027-02-12', '2027-02-13'], ['2027-03-12', '2027-03-13'], ['2027-04-12', '2027-04-13']] as [string, string][];
  const kept = (id: string, [startDay, endDay]: [string, string], change: Partial<Entry>) => existing({ id, startDay, endDay, includeInTimeline: true, ...change });
  const agenda = [
    kept('ana', first!, { title: 'Ana (Airbnb)', description: 'Código Airbnb: HMANA' }),
    kept('bia', second!, { title: 'Bia (Airbnb) (Cancelada)', description: 'Código Airbnb: HMBIA', includeInTimeline: false }),
    kept('bloqueio', third!, { title: 'Bloqueio', description: 'Bloqueio do Airbnb' }),
    kept('caio', fourth!, { title: 'Caio (Bloqueio) (Cancelado)', description: 'Bloqueio do Airbnb', includeInTimeline: false }),
  ];
  let id = 0;
  const plan = planChanges([
    item('cancelled', 'reservation', 'HMANA', 'Ana (Airbnb) (Cancelada) (Reembolsada)', first!, { refunded: true }), item('new', 'reservation', 'HMDANI', 'Dani (Airbnb)', first!),
    item('new', 'reservation', 'HMEVA', 'Eva (Airbnb)', second!),
    item('new', 'reservation', 'HMFABI', 'Fabi (Airbnb)', third!), item('cancelled', 'block', 'b1', 'Bloqueio (Cancelado)', third!, { before: { checkIn: third![0], checkOut: third![1], title: 'Bloqueio' } }),
    item('new', 'block', 'b2', 'Gil (Bloqueio)', fourth!),
  ], domo, builtInDefaults, agenda, () => `n${++id}`);
  expect(plan.create.map(({ entry }) => entry.title)).toEqual(['Dani (Airbnb)', 'Eva (Airbnb)', 'Fabi (Airbnb)', 'Gil (Bloqueio)']);
  expect([plan.remove.map(({ entry }) => entry.id), plan.update.map(({ original }) => original.id), plan.present]).toEqual([['ana'], ['bloqueio'], []]);
  // The one that stands again comes back to the Cronograma, with the money of now.
  const back = planChanges([item('changed', 'reservation', 'HMBIA', 'Bia (Airbnb)', second!), item('changed', 'block', 'b3', 'Caio (Bloqueio)', fourth!, { before: { checkIn: fourth![0], checkOut: fourth![1], title: 'Caio (Bloqueio) (Cancelado)' } })],
    domo, builtInDefaults, agenda.map(entry => entry.id === 'bia' ? { ...entry, description: 'O hóspede pagou: R$ 1.423,00<br>Você recebe: R$ 0,00<br>Código Airbnb: HMBIA' } : entry), () => 'novo');
  expect(back.update.map(({ original, entry }) => [original.id, entry.title, entry.includeInTimeline])).toEqual([['bia', 'Bia (Airbnb)', true], ['caio', 'Caio (Bloqueio)', true]]);
  expect(back.update[0]!.entry.description).toBe('O hóspede pagou: R$ 500,00<br>Você recebe: R$ 400,00<br>Código Airbnb: HMBIA');
});

it('a reserva escrita à mão é achada quando muda ou é cancelada, e o que já entrou não fica por aplicar', () => {
  const change = (action: 'changed' | 'cancelled', key: string, name: string, checkIn: string, checkOut: string, before: [string, string]): PanelChange =>
    ({ action, kind: 'reservation', key, checkIn, checkOut, title: `${name} (Airbnb)${action === 'cancelled' ? ' (Cancelada)' : ''}`, before: { checkIn: before[0], checkOut: before[1], title: `${name} (Airbnb)` }, refunded: action === 'cancelled' });
  const agenda = [existing({ id: 'fulana', startDay: '2027-01-12', endDay: '2027-01-14', title: 'Fulana', description: 'Chega tarde' }), existing({ id: 'mila', startDay: '2027-02-12', endDay: '2027-02-14', title: 'Mila' })];
  const plan = planChanges([change('changed', 'HMFULANA', 'Fulana De Teste', '2027-01-13', '2027-01-15', ['2027-01-12', '2027-01-14']), change('cancelled', 'HMMILA', 'Míla Souza', '2027-02-12', '2027-02-14', ['2027-02-12', '2027-02-14'])], domo, builtInDefaults, agenda, () => 'novo');
  expect(plan.create).toEqual([]);
  expect(plan.update.map(({ original, entry }) => [original.id, entry.startDay, entry.description])).toEqual([['fulana', '2027-01-13', 'Chega tarde\nCódigo Airbnb: HMFULANA']]);
  expect(plan.remove.map(({ entry, label }) => [entry.id, label])).toEqual([['mila', 'Míla Souza (Airbnb) (Cancelada) · 12/02 a 14/02, na agenda como "Mila"']]);
  // Without the panel at the end, everything already applied is told to it in the next try.
  const left = planLeft(plan, new Set(['HMFULANA']));
  expect([left.update, left.remove.map(item => item.key), left.present.map(item => item.key)]).toEqual([[], ['HMMILA'], ['HMFULANA']]);
});

it('a reserva que mudou ou foi cancelada não mexe no compromisso de outra pessoa nos mesmos dias', () => {
  const days = { checkIn: '2027-01-12', checkOut: '2027-01-14' };
  const on = (id: string, title: string) => existing({ id, startDay: days.checkIn, endDay: days.checkOut, title });
  const guest = { name: 'Ana Souza', phone: '', paidCents: 0, payoutCents: 0 };
  const cancelled: PanelChange = { action: 'cancelled', kind: 'reservation', key: 'HMANA', ...days, title: 'Ana Souza (Airbnb) (Cancelada)', before: { ...days, title: 'Ana Souza (Airbnb)' }, guest };
  const plan = (change: PanelChange, ...agenda: Entry[]) => planChanges([change], domo, builtInDefaults, agenda, () => 'novo');
  const others = [on('pedro', 'Pedro (Fora)'), on('mariana', 'Mariana'), on('direto', 'Ana (Fora)'), on('dalva', 'Ana Dalva')];
  for (const change of [{ ...cancelled, refunded: true }, cancelled]) {
    expect(plan(change, ...others)).toMatchObject({ create: [], update: [], remove: [], present: [{ label: 'Ana Souza (Airbnb) (Cancelada) · 12/01 a 14/01 (não estava na agenda)' }] });
  }
  const moved = plan({ ...cancelled, action: 'changed', checkIn: '2027-01-20', checkOut: '2027-01-22', title: 'Ana Souza (Airbnb)' }, ...others);
  expect([moved.update, moved.create.map(({ entry }) => entry.startDay)]).toEqual([[], ['2027-01-20']]);
  expect(plan({ ...cancelled, refunded: true }, ...others, on('ana', 'ANA')).remove.map(({ entry }) => entry.id)).toEqual(['ana']);
  // Of two with the first name, the one that has the surname too; without a surname from the panel, the first name is enough.
  for (const title of ['Ana Souza', 'Estadia da Ana S.', 'Ana Airbnb', 'Ana Reserva', 'Reserva Ana Chalé', 'Ana Dalva Souza']) expect(plan({ ...cancelled, refunded: true }, ...others, on('ela', title)).remove.map(({ entry }) => entry.id), title).toEqual(['ela']);
  expect(plan({ ...cancelled, refunded: true }, on('ana', 'Ana'), on('ela', 'Ana Souza')).remove.map(({ entry }) => entry.id)).toEqual(['ela']);
  expect(plan({ ...cancelled, refunded: true, title: 'Ana (Airbnb) (Cancelada)', before: { ...days, title: 'Ana (Airbnb)' }, guest: { ...guest, name: 'Ana' } }, on('dalva', 'Ana Dalva')).remove.map(({ entry }) => entry.id)).toEqual(['dalva']);
  expect(plan({ ...cancelled, refunded: true }, on('outra', 'Ana Reserva Dalva')).remove).toEqual([]);
  // Of two equally alike, the one that says nothing else.
  expect(plan({ ...cancelled, refunded: true, title: 'Ana (Airbnb) (Cancelada)', before: { ...days, title: 'Ana (Airbnb)' }, guest: { ...guest, name: 'Ana' } }, on('souza', 'Ana Souza'), on('ana', 'Ana Domo')).remove.map(({ entry }) => entry.id)).toEqual(['ana']);
  const block: PanelChange = { action: 'cancelled', kind: 'block', key: 'b1', ...days, title: 'Bloqueio (Cancelado)', before: { ...days, title: 'Bloqueio' } };
  expect(plan(block, ...others).update).toEqual([]);
  expect(plan(block, ...others, on('meu', 'Bloqueio da obra')).update.map(({ original }) => original.id)).toEqual(['meu']);
  // With his name in the note, the block goes and the stay he closed directly remains; new days of the block are his too.
  const noted: PanelChange = { ...block, title: 'Pedro (Bloqueio) (Cancelado)', before: { ...days, title: 'Pedro (Bloqueio)' } };
  expect(plan(noted, ...others)).toMatchObject({ update: [], present: [{ key: 'b1' }] });
  expect(plan({ ...noted, action: 'changed', checkOut: '2027-01-15', title: 'Pedro (Bloqueio)' }, ...others).update.map(({ original }) => original.id)).toEqual(['pedro']);
});

it('aceita do painel só pedidos de arquivo JSON com nome e tamanho sensatos', () => {
  expect(panelFileRequest({ id: 1, type: 'openFile' })).toEqual({ id: 1, type: 'openFile' });
  expect(panelFileRequest({ id: 2, type: 'saveFile', name: 'agente-de-resposta-2026-12-18-1500.json', text: '{}' })).toMatchObject({ name: 'agente-de-resposta-2026-12-18-1500.json' });
  expect(panelFileRequest({ id: 3, type: 'saveFile', name: '../../etc/x.sh', text: '{}' })).toMatchObject({ name: 'air-domo.json' });
  expect([{ type: 'openFile' }, { id: 4, type: 'saveFile', text: 'x'.repeat(1_000_001) }, { id: 5, type: 'apagar' }, null, 'texto'].map(panelFileRequest))
    .toEqual([undefined, undefined, undefined, undefined, undefined]);
});

it('põe a decoração paga das 14:00 às 14:30 da entrada, com despertadores a 2 dias, 1 dia e no dia, e a de R$250 também uma semana antes', () => {
  const decorations = [
    { key: 'decoracao:HMUM', code: 'HMUM', title: 'Decoração R$100 (Hóspede Exemplo)', day: '2027-01-12', price: 100 },
    { key: 'decoracao:HMDOIS', code: 'HMDOIS', title: 'Decoração R$250 (Ana Exemplo)', day: '2027-01-20', price: 250 },
    { key: 'decoracao:HMJA', code: 'HMJA', title: 'Decoração R$100 (Bruno Exemplo)', day: '2027-01-25', price: 100 },
  ];
  const agenda = [existing({ id: 'ja', startDay: '2027-01-25', title: 'Decoração R$100 (Bruno Exemplo)', description: 'Decoração de R$100\nDecoração do Código Airbnb: HMJA' })];
  let id = 0;
  const plan = planDecorations({ create: [], update: [], remove: [], present: [] }, decorations, domo, builtInDefaults, agenda, () => `n${++id}`);
  expect(plan.present.map(item => item.key)).toEqual(['decoracao:HMJA']);
  expect(plan.create.map(({ entry }) => [entry.title, entry.startDay, entry.startTime, entry.endDay, entry.endTime, entry.alarms?.map(alarm => [alarm.alarmOffset, alarm.alarmTime])])).toEqual([
    ['Decoração R$100 (Hóspede Exemplo)', '2027-01-12', '14:00', '2027-01-12', '14:30', [[2880, '14:00'], [1440, '14:00'], [0, '14:00']]],
    ['Decoração R$250 (Ana Exemplo)', '2027-01-20', '14:00', '2027-01-20', '14:30', [[10080, '14:00'], [2880, '14:00'], [1440, '14:00'], [0, '14:00']]],
  ]);
  expect(entryAlerts(plan.create[0]!.entry).alarm).toBe(true);
  // A new price takes the place of the old one in the same commitment.
  const changed = planDecorations({ create: [], update: [], remove: [], present: [] }, [{ ...decorations[2]!, title: 'Decoração R$250 (Bruno Exemplo)', price: 250 }], domo, builtInDefaults, agenda, () => 'x');
  expect(changed.update.map(({ original, entry }) => [original.id, entry.title, entry.alarms?.length])).toEqual([['ja', 'Decoração R$250 (Bruno Exemplo)', 4]]);
});
