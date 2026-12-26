import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { freeTime, searchAgenda } from '../core/assistant/agendaRead';
import { batchSummary, batchToolOutput, prepareBatch, type BatchContext, type BatchRecord } from '../core/assistant/batch';
import { detailRows } from '../core/assistant/entryText';
import { conflictAlert, conflictDays, loadBusy, proposalAlerts, proposedChange, type Proposed } from '../core/assistant/proposalAlerts';
import { creationDefaults } from '../core/settings/creationDefaults';
import { freshEntry, type Calendar, type Entry } from '../core/model';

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

  it('busca por texto sem acentos e por campos, em ordem de horário', async () => {
    const found = await searchAgenda({ text: 'clinica', kind: 'event' }, { events, alarms, calendars }, now);
    expect(found.results).toMatchObject([{ id: 'dentista', day: '2027-03-03', start: '15:00', calendar: 'Pessoal', location: 'Clínica Sorriso' }]);
    const wednesdays = await searchAgenda({ kind: 'event', weekday: 3, toDay: '2027-03-07' }, { events, alarms, calendars }, now);
    expect(wednesdays.results.map(item => item.id)).toEqual(['academia', 'dentista']);
    const work = await searchAgenda({ calendar: 'trabalho', kind: 'event' }, { events, alarms, calendars }, now);
    expect(work.results.map(item => item.id)).toEqual(['reuniao']);
  });

  it('filtra despertadores ligados, por dia e horário, com o próximo toque', async () => {
    const on = await searchAgenda({ kind: 'alarm', enabled: true }, { events, alarms, calendars }, now);
    expect(on.results).toMatchObject([{ id: 'acordar', time: '06:30', repeat: 'seg,ter,qua,qui,sex', nextRing: '2027-03-02T06:30' }]);
    expect((await searchAgenda({ kind: 'alarm', timeFrom: '12:00' }, { events, alarms, calendars }, now)).results.map(item => item.id)).toEqual(['cochilo']);
  });

  it('atende qualquer limite e manda os campos inteiros, sem cortar', async () => {
    const title = 'Despertador com um nome bem comprido '.repeat(4).trim();
    const many = Array.from({ length: 230 }, (_, index) => ({ ...freshEntry(`a${index}`, null, '2027-03-01', 'alarm'), zone,
      title: index ? `Alarme ${index}` : title, startTime: `${String(Math.floor(index / 60) + 6).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}` }));
    const found = await searchAgenda({ kind: 'alarm', limit: 500 }, { events: [], alarms: many, calendars: [] }, now);
    expect(found).toMatchObject({ total: 230, shown: 230, offset: 0 });
    expect(found).not.toHaveProperty('nextOffset');
    expect(found.results[0].title).toBe(title);
  });
  it('pagina resultados com offset e diz como pedir a página seguinte', async () => {
    const first = await searchAgenda({ kind: 'event', limit: 2, toDay: '2027-03-31' }, { events, alarms, calendars }, now);
    expect(first).toMatchObject({ shown: 2, offset: 0, nextOffset: 2, note: expect.stringContaining('offset 2') });
    expect(first.total).toBeGreaterThan(2);
    const second = await searchAgenda({ kind: 'event', limit: 2, offset: 2, toDay: '2027-03-31' }, { events, alarms, calendars }, now);
    expect(second.offset).toBe(2);
    expect(second.results[0]).not.toEqual(first.results[0]);
  });
  it('busca períodos longos sem recusar', async () => {
    await expect(searchAgenda({ kind: 'event', toDay: '2030-12-31' }, { events, alarms, calendars }, now)).resolves.toMatchObject({ offset: 0 });
  });

  it('acha horários livres ignorando eventos marcados como livres e os que começam depois do fim do dia', () => {
    const free = freeTime({ fromDay: '2027-03-03', toDay: '2027-03-03', dayStart: '08:00', dayEnd: '18:00', minMinutes: 30 },
      { events: [...events, event('almoco', 'Almoço', '2027-03-03', '12:00', '13:00', { busy: false }), event('jantar', 'Jantar', '2027-03-03', '19:00', '21:00')], calendars }, now);
    expect(free.days).toEqual([{ day: '2027-03-03', weekday: 'qua', free: ['08:00-15:00', '16:00-18:00'] }]);
  });

  it('mostra o dia e o status de cada ocorrência no fuso do celular e diz o que dá para mudar num evento do Google', async () => {
    const schedule = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'DTSTART:20270303T010000Z', 'DTEND:20270303T020000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const synced = { calendarId: 'trabalho', googleSource: 'g1' };
    const data = { alarms: [], calendars, events: [
      event('aula', 'Aula', '2027-03-03', '01:00', '02:00', { ...synced, zone: 'UTC', icalSeries: true, icalSchedule: schedule,
        occurrenceStatuses: { [String(+DateTime.fromISO('2027-03-10T01:00:00Z'))]: 'done' } }),
      event('voo', 'Voo', '2027-03-04', '01:30', '04:00', { ...synced, zone: 'UTC' }),
      event('leitura', 'Leitura', '2027-03-05', '10:00', '11:00', { calendarId: 'feriados', googleSource: 'g2' }),
    ] };
    const { results } = await searchAgenda({ kind: 'event', toDay: '2027-03-10' }, data, now);
    expect(results.map(item => [item.id, item.day, item.start, item.endDay ?? item.day, item.status, item.google])).toEqual([
      ['aula', '2027-03-02', '22:00', '2027-03-02', undefined, expect.stringContaining('edit_event')],
      ['voo', '2027-03-03', '22:30', '2027-03-04', undefined, undefined],
      ['leitura', '2027-03-05', '10:00', '2027-03-05', undefined, expect.stringContaining('só no Google Agenda')],
      ['aula', '2027-03-09', '22:00', '2027-03-09', 'done', expect.stringContaining('edit_event')],
    ]);
  });

  it('filtra por participantes de um domínio sem contar o usuário nem salas, e não revela os e-mails', async () => {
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
    const company = (await searchAgenda({ kind: 'event', guestDomain: 'empresa.com' }, data, now)).results;
    expect(company).toEqual([expect.objectContaining({ id: 'time', guests: { count: 2, domains: ['cliente.com', 'empresa.com'] } })]);
    expect(JSON.stringify(company)).not.toContain('ana@');
    expect((await searchAgenda({ kind: 'event', withGuests: false }, data, now)).results.map(item => item.id)).toEqual(['foco', 'sala']);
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
    expect(item.changes).toContain('Despertadores: Nenhum → 30 min antes "Preparar a reunião"; 15 min antes "Entrar na call"');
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
    expect(item.changes).toEqual(expect.arrayContaining(['Hora inicial: 06:30 → 06:00', 'Aumento gradual: Desligado → 1 min', 'Pausa: Sem pausa → Pausa de 10/03/2027 a 12/03/2027 · 3 dias']));
    expect(item.changes).toHaveLength(3);
  });

  it('mudar um despertador desligado o liga, menos quando o pedido é deixar desligado ou só pular um dia', () => {
    const off = { ...alarm('acordar', 'Acordar', '06:30', [1, 2, 3, 4, 5], false), skipDay: '2027-03-02' };
    const update = (fields: Record<string, unknown>) => prepareBatch('update_alarms', { items: [{ id: 'acordar', ...fields }] }, context({ acordar: off }))[0];
    for (const fields of [{ snooze: 7 }, { group: 'Semana' }]) {
      expect(update(fields)).toMatchObject({ entry: { enabled: true, skipDay: '' }, changes: expect.arrayContaining(['Ligado: Não → Sim']) });
    }
    expect(update({ snooze: 7, skipDay: '2027-03-03' }).entry).toMatchObject({ enabled: true, skipDay: '2027-03-03' });
    expect(update({ snooze: 7, enabled: false }).entry).toMatchObject({ enabled: false, snooze: 7 });
    expect(update({ skipDay: '2027-03-03' }).entry!.enabled).toBe(false);
    // De uma vez só e em soneca, continua no dia dele, ou a soneca acabaria.
    const today = now.setZone(off.zone).toFormat('yyyy-MM-dd');
    const once: Entry = { ...off, enabled: true, skipDay: '', frequency: 'none', weekdays: [], startDay: today, endDay: today, startTime: '00:00', endTime: '00:00', alarmTime: '00:00' };
    const original = +DateTime.fromISO(`${today}T00:00`, { zone: once.zone });
    const louder = (held: { source: string; original: number }[]) => prepareBatch('update_alarms', { items: [{ id: 'acordar', snooze: 7 }] }, { ...context({ acordar: once }), held })[0].entry!.startDay;
    expect(louder([{ source: 'acordar', original }])).toBe(today);
    expect(louder([]) > today).toBe(true);
  });

  it('entende o horário pedido no fuso do celular e grava no fuso do compromisso', () => {
    const update = (before: Entry, fields: Record<string, unknown>, at = now) =>
      prepareBatch('update_events', { items: [{ id: before.id, ...fields }] }, { ...context({ [before.id]: before }), now: at })[0];
    const instant = (item: { entry?: Entry }) => DateTime.fromISO(`${item.entry!.startDay}T${item.entry!.startTime}`, { zone: item.entry!.zone }).setZone(zone).toFormat('yyyy-MM-dd HH:mm');
    // 01:00 UTC on the 4th is 22:00 on the 3rd here.
    const flight = event('voo', 'Voo', '2027-03-04', '01:00', '02:00', { zone: 'UTC', calendarId: 'trabalho', googleSource: 'g1' });
    const moved = update(flight, { startTime: '16:00' });
    expect(moved.changes).toEqual(['Hora inicial: 22:00 → 16:00', 'Hora final: 23:00 → 17:00']);
    expect(moved.entry).toMatchObject({ zone: 'UTC', startDay: '2027-03-03', startTime: '19:00', endTime: '20:00' });
    expect(instant(update(flight, { startDay: '2027-03-05' }))).toBe('2027-03-05 22:00');
    const renamed = update(flight, { title: 'Voo de volta' });
    expect(renamed.changes).toEqual(['Título: Voo → Voo de volta']);
    expect(renamed.entry).toMatchObject({ zone: 'UTC', startDay: '2027-03-04', startTime: '01:00', endDay: '2027-03-04' });
    // The days of a new repetition are the ones the user reads.
    expect(update({ ...flight, googleSource: undefined, calendarId: 'pessoal' }, { weekdays: [3] }).entry)
      .toMatchObject({ zone, startDay: '2027-03-03', startTime: '22:00', weekdays: [3], frequency: 'weekly' });
    // A series from New York's winter, asked about in its summer: what counts is the hour of the next times.
    const daily = event('daily', 'Daily', '2027-01-04', '10:00', '10:30', { zone: 'America/New_York', frequency: 'weekly', weekdays: [1] });
    const summer = update(daily, { startTime: '16:00' }, DateTime.fromISO('2027-07-01T09:00:00', { zone }));
    expect(summer.changes).toEqual(['Hora inicial: 11:00 → 16:00', 'Hora final: 11:30 → 16:30']);
    expect(summer.entry).toMatchObject({ zone: 'America/New_York', startDay: '2027-01-04', startTime: '15:00', endTime: '15:30' });
  });

  it('mantém a quantidade de vezes, onde ficam os avisos e o dia do aviso de dia inteiro, e não marca a série toda como feita', () => {
    const update = (before: Entry, fields: Record<string, unknown>) =>
      prepareBatch('update_events', { items: [{ id: before.id, ...fields }] }, context({ [before.id]: before }))[0];
    const physio = event('fisio', 'Fisioterapia', '2027-03-01', '08:00', '09:00', { frequency: 'weekly', weekdays: [1], count: 5, until: '2027-03-29' });
    expect(update(physio, { weekdays: [1, 3] }).entry).toMatchObject({ count: 5, until: '2027-03-15' });
    expect(update(physio, { until: '2027-04-30' }).entry).toMatchObject({ until: '2027-04-30', count: undefined });
    expect(update(physio, { status: 'done' }).problem).toMatch(/cada dia/);
    const synced = event('reuniao', 'Reunião', '2027-03-02', '10:00', '11:00', { calendarId: 'trabalho', googleSource: 'g1', mode: 'notification', offsets: [0] });
    expect(update(synced, { notificationOffsets: [30] }).entry).toMatchObject({ offsets: [30], googleAlertOverride: false });
    expect(update({ ...synced, calendarId: 'feriados' }, { notificationOffsets: [30] }).entry).toMatchObject({ offsets: [30], googleAlertOverride: true });
    // Google counts a whole day's notices from midnight: "on the day at 9" is only possible the day before.
    const [party] = prepareBatch('create_events', { items: [{ title: 'Festa', startDay: '2027-03-06', allDay: true, calendar: 'Trabalho', notificationOffsets: [0] }] }, context());
    expect(party.problem).toBeUndefined();
    expect(party.entry!.offsets).toEqual([1440]);
    expect(update(synced, { allDay: true }).entry).toMatchObject({ allDay: true, offsets: [1440] });
  });

  it('mostra a mudança com os nomes, as datas e as durações do resto do app, e diz quando nada muda', () => {
    const dentista = event('dentista', 'Dentista', '2027-03-02', '10:00', '11:00', { mode: 'alarm', alarmOffset: 90 });
    const ask = (changes: Record<string, unknown>, entry = dentista) => prepareBatch('update_events', { items: [{ id: entry.id, ...changes }] }, context({ [entry.id]: entry }))[0];
    expect(ask({ startDay: '2027-03-04', frequency: 'weekly', weekdays: [4], until: '2027-04-01', color: '#60a5fa', visibility: 'private', attendance: 'online',
      busy: false, notificationOffsets: [0, 1440], alarmOffset: 0 }).changes).toEqual([
      'Início: 02/03/2027 → 04/03/2027', 'Repetição: Não se repete → Toda semana: quinta, até 01/04/2027', 'Modalidade: Presencial → Online',
      'Disponibilidade: Ocupado → Livre', 'Visibilidade: Padrão → Privado', 'Cor: Da agenda → Azul',
      'Notificar: Sem notificação → no horário, 1 d antes', 'Despertadores: 1 h 30 min antes → no horário']);
    expect(ask({ status: 'pending' }).problem).toBe('Nada mudaria neste compromisso.');
    // The same alarm at the same time, ringing in another way.
    const own = { ...dentista, alarms: [{ id: 'um', alarmOffset: 90, alarmTime: '09:00', sound: 'default' as const, vibrate: true, snooze: 10, ringMinutes: 5, rampSeconds: 45, alarmNoticeOffset: 120 }] };
    expect(ask({ alarms: [{ offset: 90, snooze: 75, sound: 'silent' }] }, own).changes).toEqual([
      'Despertador 1 h 30 min antes: Alerta padrão, Soneca 10 min → Sem som, Soneca 1 h 15 min']);
  });

  it('mostra nos detalhes tudo o que vai ser gravado', () => {
    const [item] = prepareBatch('create_events', { items: [{ title: 'Oficina', startDay: '2027-03-05', startTime: '09:00', endTime: '10:00', location: 'Sala 1',
      description: 'Levar caderno', guests: 'ana@exemplo.com, beto@exemplo.com', frequency: 'weekly', weekdays: [5], notificationOffsets: [10], wake: true, alarmOffset: 30 }] }, context());
    expect(Object.fromEntries(detailRows(item.entry!, calendars, now))).toMatchObject({ Agenda: 'Pessoal', Local: 'Sala 1', Descrição: 'Levar caderno',
      Participantes: 'ana@exemplo.com, beto@exemplo.com', Repetição: 'Toda semana: sexta', Notificar: '10 min antes', Status: 'Pendente',
      Despertador: expect.stringMatching(/^30 min antes · Alerta padrão · Vibra · Soneca/) });
  });

  it('avisa no cartão o que já passou, o que não vai tocar, os participantes e o conflito de horário', async () => {
    const alertsOf = (item: Proposed) => proposalAlerts(item, calendars, now);
    const [past, late, off, once] = [
      ...prepareBatch('create_events', { items: [{ title: 'Ontem', startDay: '2027-02-28', startTime: '10:00', wake: false },
        { title: 'Logo', startDay: '2027-03-01', startTime: '09:20', wake: true, alarmOffset: 30, guests: 'ana@exemplo.com' }] }, context()),
      ...prepareBatch('create_alarms', { items: [{ title: 'Desligado', startTime: '07:00', weekdays: [1], enabled: false }] }, context()),
      { operation: 'edit' as const, kind: 'alarm' as const, before: alarm('velho', 'Velho', '08:00', []), entry: alarm('velho', 'Velho 2', '08:00', []) }];
    expect(alertsOf(past)).toEqual(['Esta data já passou.']);
    expect(alertsOf(late)).toEqual(['A hora do despertador já passou: 30 min antes.', '1 participante: fica só no Life, sem convite por e-mail.']);
    expect(alertsOf(off)).toEqual(['Despertador desligado: não vai tocar.']);
    expect(alertsOf(once)).toEqual(['Este horário já passou: não vai tocar.']);
    const invited = event('google', 'Reunião', '2027-03-02', '10:00', '11:00', { calendarId: 'trabalho', googleSource: 'g1', mode: 'alarm', alarmOffset: 15,
      googleDetails: { attendees: [{ email: 'ana@exemplo.com' }, { email: 'eu@exemplo.com', organizer: true }] } as Entry['googleDetails'] });
    expect(alertsOf({ operation: 'edit', before: invited, entry: { ...invited, title: 'Outra', mode: 'silent' }, google: true, targetId: 'google' })).toEqual([
      'O despertador deste compromisso deixa de tocar.', '1 participante no Google: ninguém recebe e-mail desta mudança.']);

    const agenda = [event('dentista', 'Dentista', '2027-03-05', '09:30', '10:30'), event('livre', 'Livre', '2027-03-05', '09:00', '10:00', { busy: false }),
      event('aula', 'Aula', '2027-02-05', '09:45', '10:15', { frequency: 'weekly' })];
    const items = prepareBatch('create_events', { items: [{ title: 'Um', startDay: '2027-03-05', startTime: '09:00', endTime: '10:00' },
      { title: 'Dois', startDay: '2027-03-05', startTime: '09:50', endTime: '09:55' }] }, context()) as Proposed[];
    const conflicts = async (list: Proposed[], chosen: number[]) => {
      const busy = await loadBusy(conflictDays(list, now), calendars, async () => agenda);
      return list.map((_, index) => conflictAlert(index, list, new Set(chosen), busy, now));
    };
    expect(await conflicts(items, [0, 1])).toEqual(['Mesmo horário de “Dentista”, 05/03 das 09:30 às 10:30, e de mais 2.', 'Mesmo horário de “Um”, 05/03 das 09:00 às 10:00, e de mais 2.']);
    // Left out, the other proposal takes no time; and what a chosen one moves away no longer does.
    const moved: Proposed = { operation: 'edit', targetId: 'dentista', before: agenda[0], entry: { ...agenda[0]!, startTime: '15:00', endTime: '16:00' } };
    expect((await conflicts([items[0]!, moved], [0]))[0]).toMatch(/“Dentista”.*mais 1/);
    expect(await conflicts([items[0]!, moved], [0, 1])).toEqual(['Mesmo horário de “Aula”, 05/03 das 09:45 às 10:15.', undefined]);
    // One day of a series does not meet itself; another day of it still counts.
    const day = { ...agenda[2]!, startDay: '2027-03-05', endDay: '2027-03-05' };
    const only = (startDay: string) => [proposedChange('edit', { ...day, startDay, endDay: startDay, startTime: '10:10', endTime: '10:20' }, { entry: agenda[2]!, detail: day }, true)];
    expect(await conflicts(only('2027-03-05'), [0])).toEqual(['Mesmo horário de “Dentista”, 05/03 das 09:30 às 10:30.']);
    expect(await conflicts(only('2027-03-12'), [0])).toEqual(['Mesmo horário de “Aula”, 12/03 das 09:45 às 10:15.']);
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
    expect(allowed[0]).toMatchObject({ operation: 'edit', changes: ['Status: Pendente → Finalizado'] });
    expect(allowed[0]).not.toHaveProperty('google');
    // Notifications and Google's colors of a Google event go to Google after the approval; other colors are refused.
    const sent = prepareBatch('update_events', { items: [{ id: 'google', notificationOffsets: [15] }] }, context({ google: synced }));
    expect(sent[0]).toMatchObject({ google: true, entry: { offsets: [15] } });
    // Title and time of a Google event in an agenda with sending also go to Google; a series takes text only.
    const moved = prepareBatch('update_events', { items: [{ id: 'google', title: 'Outro nome', startTime: '15:00' }] }, context({ google: synced }));
    expect(moved[0]).toMatchObject({ google: true, entry: { title: 'Outro nome', startTime: '15:00', endTime: '16:00' } });
    const series = { ...synced, icalSeries: true };
    // Of a divided series, only the start Google knows: another one would go there as a change of date.
    const part = { ...series, icalSchedule: 'BEGIN:VEVENT\nDTSTART:20270302T100000\nRRULE:FREQ=DAILY\nEND:VEVENT', recurrenceRange: { from: +DateTime.fromISO('2027-03-08T10:00', { zone }) } };
    expect(prepareBatch('update_events', { items: [{ id: 'google', title: 'Outro nome' }] }, context({ google: part }))[0].entry).toMatchObject({ startDay: '2027-03-02' });
    expect(prepareBatch('update_events', { items: [{ id: 'google', startTime: '15:00' }] }, context({ google: series }))[0].problem).toMatch(/um dia de cada vez/);
    const readOnly = { ...synced, calendarId: 'feriados' };
    expect(prepareBatch('update_events', { items: [{ id: 'google', title: 'X' }] }, context({ google: readOnly }))[0].problem).toMatch(/não recebe alterações/);
    // An invitation the organizer did not open to changes keeps its time, as in Google Agenda; notifications still change.
    const invited = { ...synced, googleDetails: { reminders: [], usesDefaultReminders: true, organizer: { email: 'chefe@empresa.com' } } };
    const refused = prepareBatch('update_events', { items: [{ id: 'google', startTime: '15:00' }] }, context({ google: invited }));
    expect(refused[0].problem).toMatch(/só quem organiza este evento \(chefe@empresa.com\)/);
    // The card names the organizer; the model does not hear who it is.
    expect(batchToolOutput(refused).problems).toEqual([{ index: 0, problem: expect.stringMatching(/só quem organiza este evento muda título/) }]);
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
