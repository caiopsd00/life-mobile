import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { freeTime, searchAgenda } from '../src/assistant/agendaRead';
import { batchSummary, prepareBatch, type BatchContext, type BatchRecord } from '../src/assistant/batch';
import { creationDefaults } from '../src/settings/creationDefaults';
import { freshEntry, type Calendar, type Entry } from '../src/model';

const zone = 'America/Sao_Paulo';
const now = DateTime.fromISO('2027-03-01T09:00:00', { zone }); // segunda-feira
const pessoal = { id: 'pessoal', name: 'Pessoal', color: '#cae211', visible: true, mode: 'notification' } as Calendar;
const google = { id: 'trabalho', name: 'Trabalho', color: '#4285f4', visible: true, mode: 'notification', googleSource: 'g1', googleWritable: true } as Calendar;
const feriados = { id: 'feriados', name: 'Feriados', color: '#999999', visible: true, mode: 'notification', imported: true } as Calendar;
const calendars = [pessoal, google, feriados];
const event = (id: string, title: string, day: string, start: string, end: string, extra: Partial<Entry> = {}): Entry =>
  ({ ...freshEntry(id, 'pessoal', day), zone, title, startDay: day, endDay: day, startTime: start, endTime: end, ...extra });
const alarm = (id: string, title: string, time: string, weekdays: number[], enabled = true): Entry =>
  ({ ...freshEntry(id, null, '2027-03-01', 'alarm'), zone, title, startTime: time, weekdays, frequency: weekdays.length ? 'weekly' : 'none', enabled });
const context = (records: Record<string, Entry> = {}): BatchContext => {
  let next = 0;
  return { now, calendars, defaults: creationDefaults({ alarm: { rampSeconds: 45 } }), newId: () => `novo-${++next}`,
    records: new Map(Object.entries(records).map(([id, entry]) => [id, { entry, revision: 3 } satisfies BatchRecord])) };
};

describe('consultas do Assistente', () => {
  const events = [
    event('dentista', 'Dentista', '2027-03-03', '15:00', '16:00', { location: 'Clínica Sorriso' }),
    event('reuniao', 'Reunião de planejamento', '2027-03-02', '10:00', '11:00', { calendarId: 'trabalho' }),
    event('academia', 'Academia', '2027-03-01', '07:00', '08:00', { frequency: 'weekly', weekdays: [1, 3, 5] }),
  ];
  const alarms = [alarm('acordar', 'Acordar', '06:30', [1, 2, 3, 4, 5]), alarm('cochilo', 'Cochilo', '14:00', [], false)];

  it('busca por texto sem acentos e por campos, em ordem de horário', () => {
    const found = searchAgenda({ text: 'clinica', kind: 'event' }, { events, alarms, calendars }, now);
    expect(found.results).toMatchObject([{ id: 'dentista', day: '2027-03-03', start: '15:00', calendar: 'Pessoal', location: 'Clínica Sorriso' }]);
    const wednesdays = searchAgenda({ kind: 'event', weekday: 3, toDay: '2027-03-07' }, { events, alarms, calendars }, now);
    expect(wednesdays.results.map(item => item.id)).toEqual(['academia', 'dentista']);
    const work = searchAgenda({ calendar: 'trabalho', kind: 'event' }, { events, alarms, calendars }, now);
    expect(work.results.map(item => item.id)).toEqual(['reuniao']);
  });

  it('filtra despertadores ligados, por dia e horário, com o próximo toque', () => {
    const on = searchAgenda({ kind: 'alarm', enabled: true }, { events, alarms, calendars }, now);
    expect(on.results).toMatchObject([{ id: 'acordar', time: '06:30', repeat: 'seg,ter,qua,qui,sex', nextRing: '2027-03-02T06:30' }]);
    expect(searchAgenda({ kind: 'alarm', timeFrom: '12:00' }, { events, alarms, calendars }, now).results.map(item => item.id)).toEqual(['cochilo']);
  });

  it('atende qualquer limite e manda os campos inteiros, sem cortar', () => {
    const title = 'Despertador com um nome bem comprido '.repeat(4).trim();
    const many = Array.from({ length: 230 }, (_, index) => ({ ...freshEntry(`a${index}`, null, '2027-03-01', 'alarm'), zone,
      title: index ? `Alarme ${index}` : title, startTime: `${String(Math.floor(index / 60) + 6).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}` }));
    const found = searchAgenda({ kind: 'alarm', limit: 500 }, { events: [], alarms: many, calendars: [] }, now);
    expect(found).toMatchObject({ total: 230, shown: 230, offset: 0 });
    expect(found).not.toHaveProperty('nextOffset');
    expect(found.results[0].title).toBe(title);
  });
  it('pagina resultados com offset e diz como pedir a página seguinte', () => {
    const first = searchAgenda({ kind: 'event', limit: 2, toDay: '2027-03-31' }, { events, alarms, calendars }, now);
    expect(first).toMatchObject({ shown: 2, offset: 0, nextOffset: 2, note: expect.stringContaining('offset 2') });
    expect(first.total).toBeGreaterThan(2);
    const second = searchAgenda({ kind: 'event', limit: 2, offset: 2, toDay: '2027-03-31' }, { events, alarms, calendars }, now);
    expect(second.offset).toBe(2);
    expect(second.results[0]).not.toEqual(first.results[0]);
  });
  it('busca períodos longos sem recusar', () => {
    expect(() => searchAgenda({ kind: 'event', toDay: '2030-12-31' }, { events, alarms, calendars }, now)).not.toThrow();
  });

  it('acha horários livres ignorando eventos marcados como livres', () => {
    const free = freeTime({ fromDay: '2027-03-03', toDay: '2027-03-03', dayStart: '08:00', dayEnd: '18:00', minMinutes: 30 },
      { events: [...events, event('almoco', 'Almoço', '2027-03-03', '12:00', '13:00', { busy: false })], calendars }, now);
    expect(free.days).toEqual([{ day: '2027-03-03', weekday: 'qua', free: ['08:00-15:00', '16:00-18:00'] }]);
  });

  it('filtra por participantes de um domínio sem contar o usuário nem salas, e não revela os e-mails', () => {
    const work = { ...google, googleSource: 'eu@empresa.com' } as Calendar;
    const guests = (...emails: string[]) => ({ calendarId: 'trabalho', googleDetails: { reminders: [], usesDefaultReminders: true, attendees: emails.map(email => ({ email })) } });
    const meetings = [
      event('time', 'Daily', '2027-03-02', '09:00', '09:15', guests('eu@empresa.com', 'ana@empresa.com', 'bob@cliente.com')),
      event('foco', 'Foco', '2027-03-02', '10:00', '12:00', guests('eu@empresa.com')),
      event('sala', 'Bloqueio da sala', '2027-03-02', '14:00', '15:00', { calendarId: 'trabalho', googleDetails: { reminders: [], usesDefaultReminders: true, attendees: [
        { email: 'eu@empresa.com' }, { email: 'sala@resource.calendar.google.com', resource: true }] } }),
      event('cliente', 'Cliente', '2027-03-03', '15:00', '16:00', guests('eu@empresa.com', 'bob@cliente.com')),
    ];
    const data = { events: meetings, alarms: [], calendars: [pessoal, work] };
    const company = searchAgenda({ kind: 'event', guestDomain: 'empresa.com' }, data, now).results;
    expect(company).toEqual([expect.objectContaining({ id: 'time', guests: { count: 2, domains: ['cliente.com', 'empresa.com'] } })]);
    expect(JSON.stringify(company)).not.toContain('ana@');
    expect(searchAgenda({ kind: 'event', withGuests: false }, data, now).results.map(item => item.id)).toEqual(['foco', 'sala']);
  });
});

describe('propostas em lote', () => {
  it('define os despertadores de um compromisso, copiando as configurações de um despertador avulso', () => {
    const synced = event('google', 'Reunião', '2027-03-02', '10:00', '11:00', { calendarId: 'trabalho', googleSource: 'g1',
      alarms: [{ id: 'kept', alarmOffset: 15, alarmTime: '09:00', sound: 'default', vibrate: true, snooze: 10 }] });
    const lembrete = { ...alarm('lembrete', 'Preparar a reunião', '09:30', []), sound: 'silent' as const, snooze: 5, ringMinutes: 2 };
    const [item] = prepareBatch('update_events', { items: [{ id: 'google', alarms: [
      { offset: 30, copyFrom: 'lembrete', vibrate: false }, { offset: 15, text: 'Entrar na call' },
    ] }] }, context({ google: synced, lembrete }));
    expect(item.problem).toBeUndefined();
    expect(item.entry).toMatchObject({ mode: 'alarm', alarms: [
      { id: 'novo-1', alarmOffset: 30, text: 'Preparar a reunião', sound: 'silent', snooze: 5, ringMinutes: 2, vibrate: false },
      { id: 'kept', alarmOffset: 15, text: 'Entrar na call', sound: 'default', rampSeconds: 45 },
    ] });
    expect(item.changes).toContain('Despertadores: 15 min antes → 30 min antes "Preparar a reunião"; 15 min antes "Entrar na call"');
    const [off] = prepareBatch('update_events', { items: [{ id: 'google', alarms: [] }] }, context({ google: item.entry! }));
    expect(off.entry?.mode).not.toBe('alarm');
  });

  it('cria vários despertadores de um print com os padrões do usuário', () => {
    const items = prepareBatch('create_alarms', { items: [
      { startTime: '06:00', weekdays: [1, 2, 3, 4, 5], title: 'Trabalho', group: 'Semana' },
      { startTime: '08:30', weekdays: [6, 7], enabled: false },
    ] }, context());
    expect(items).toMatchObject([
      { operation: 'create', kind: 'alarm', entry: { id: 'novo-1', title: 'Trabalho', startTime: '06:00', weekdays: [1, 2, 3, 4, 5], rampSeconds: 45, alarmGroup: 'Semana' } },
      { operation: 'create', kind: 'alarm', entry: { startTime: '08:30', weekdays: [6, 7], enabled: false } },
    ]);
    expect(batchSummary(items).text).toBe('criar 2 despertadores');
  });

  it('cria com o padrão da agenda escolhida, e o pedido vale mais que ele', () => {
    const base = context();
    const own = { ...base, calendars: calendars.map(calendar => calendar.name === 'Trabalho'
      ? { ...calendar, defaults: { alarm: { snooze: 4 }, event: { duration: 25, wake: true, alarmOffset: 50, timeline: true } } } : calendar) };
    const item = { title: 'Planejamento', startDay: '2027-03-04', startTime: '10:00', calendar: 'Trabalho' };
    const [created, asked, other] = prepareBatch('create_events', { items: [item, { ...item, wake: false, includeInTimeline: false }, { ...item, calendar: 'Pessoal' }] }, own);
    expect(created.entry).toMatchObject({ endTime: '10:25', mode: 'alarm', alarmOffset: 50, snooze: 4, rampSeconds: 45, includeInTimeline: true });
    expect(asked.entry).toMatchObject({ mode: 'notification', includeInTimeline: false });
    expect(other.entry).toMatchObject({ endTime: '11:00', mode: 'notification', snooze: 10 });
  });

  it('marca o envio ao Google e recusa agendas somente leitura', () => {
    const items = prepareBatch('create_events', { items: [
      { title: 'Planejamento', startDay: '2027-03-04', startTime: '10:00', calendar: 'Trabalho' },
      { title: 'Feriado', startDay: '2027-03-04', startTime: '10:00', calendar: 'Feriados' },
    ] }, context());
    expect(items[0]).toMatchObject({ google: true, calendarName: 'Trabalho', entry: { endTime: '11:00' } });
    expect(items[1].problem).toMatch(/não recebe compromissos/);
  });

  it('edita vários campos e mostra antes e depois, sem mexer no que não foi pedido', () => {
    const before = alarm('acordar', 'Acordar', '06:30', [1, 2, 3, 4, 5]);
    const [item] = prepareBatch('update_alarms', { items: [{ id: 'acordar', startTime: '06:00', rampSeconds: 60, pauseFrom: '2027-03-10', pauseUntil: '2027-03-12' }] },
      context({ acordar: before }));
    expect(item).toMatchObject({ operation: 'edit', targetRevision: 3, entry: { title: 'Acordar', startTime: '06:00', rampSeconds: 60,
      alarmPause: { startDay: '2027-03-10', endDay: '2027-03-12' } } });
    expect(item.changes).toEqual(expect.arrayContaining(['Hora inicial: 06:30 → 06:00', 'Aumento gradual (s): — → 60', 'Pausa: — → 2027-03-10 a 2027-03-12']));
    expect(item.changes).toHaveLength(3);
  });

  it('protege eventos do Google, ids desconhecidos e repetidos', () => {
    const synced = event('google', 'Reunião', '2027-03-02', '10:00', '11:00', { calendarId: 'trabalho', googleSource: 'g1' });
    const items = prepareBatch('update_events', { items: [
      { id: 'google', calendar: 'Pessoal' }, { id: 'google', status: 'done' }, { id: 'sumiu', title: 'X' },
    ] }, context({ google: synced }));
    expect(items[0].problem).toMatch(/não mudam de agenda/);
    expect(items[1].problem).toMatch(/repetido/);
    expect(items[2].problem).toMatch(/Não encontrei/);
    const allowed = prepareBatch('update_events', { items: [{ id: 'google', status: 'done' }] }, context({ google: synced }));
    expect(allowed[0]).toMatchObject({ operation: 'edit', changes: ['Status: — → done'] });
    expect(allowed[0]).not.toHaveProperty('google');
    // Notifications and Google's colors of a Google event go to Google after the approval; other colors are refused.
    const sent = prepareBatch('update_events', { items: [{ id: 'google', notificationOffsets: [15] }] }, context({ google: synced }));
    expect(sent[0]).toMatchObject({ google: true, entry: { offsets: [15] } });
    // Title and time of a Google event in an agenda with sending also go to Google; a series takes text only.
    const moved = prepareBatch('update_events', { items: [{ id: 'google', title: 'Outro nome', startTime: '15:00' }] }, context({ google: synced }));
    expect(moved[0]).toMatchObject({ google: true, entry: { title: 'Outro nome', startTime: '15:00', endTime: '16:00' } });
    const series = { ...synced, icalSeries: true };
    expect(prepareBatch('update_events', { items: [{ id: 'google', startTime: '15:00' }] }, context({ google: series }))[0].problem).toMatch(/editor/);
    const readOnly = { ...synced, calendarId: 'feriados' };
    expect(prepareBatch('update_events', { items: [{ id: 'google', title: 'X' }] }, context({ google: readOnly }))[0].problem).toMatch(/não recebe alterações/);
    // An invitation the organizer did not open to changes keeps its time, as in Google Agenda; notifications still change.
    const invited = { ...synced, googleDetails: { reminders: [], usesDefaultReminders: true, organizer: { email: 'chefe@empresa.com' } } };
    expect(prepareBatch('update_events', { items: [{ id: 'google', startTime: '15:00' }] }, context({ google: invited }))[0].problem)
      .toMatch(/só quem organiza este evento \(chefe@empresa.com\)/);
    expect(prepareBatch('update_events', { items: [{ id: 'google', notificationOffsets: [15] }] }, context({ google: invited }))[0].problem).toBeUndefined();
    const colors = prepareBatch('update_events', { items: [{ id: 'google', color: '#dc2127' }] }, context({ google: synced }));
    expect(colors[0]).toMatchObject({ google: true, entry: { color: '#dc2127' } });
    expect(prepareBatch('update_events', { items: [{ id: 'google', color: '#cae211' }] }, context({ google: synced }))[0].problem)
      .toMatch(/cores do Google Agenda/);
    expect(prepareBatch('delete_records', { ids: ['google'] }, context({ google: synced }))[0].problem).toMatch(/Google Agenda/);
  });

  it('recusa entradas fora do formato antes de preparar qualquer item', () => {
    expect(() => prepareBatch('create_alarms', { items: [] }, context())).toThrow(/Valores inválidos|formato/);
  });
});
