import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { freeTime, searchAgenda } from '../src/chatgpt/agenda-read';
import { batchSummary, prepareBatch, type BatchContext, type BatchRecord } from '../src/chatgpt/batch';
import { creationDefaults } from '../src/creationDefaults';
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
});

describe('propostas em lote', () => {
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
      { id: 'google', title: 'Outro nome' }, { id: 'google', status: 'done' }, { id: 'sumiu', title: 'X' },
    ] }, context({ google: synced }));
    expect(items[0].problem).toMatch(/Google Agenda/);
    expect(items[1].problem).toMatch(/repetido/);
    expect(items[2].problem).toMatch(/Não encontrei/);
    const allowed = prepareBatch('update_events', { items: [{ id: 'google', status: 'done' }] }, context({ google: synced }));
    expect(allowed[0]).toMatchObject({ operation: 'edit', changes: ['Status: — → done'] });
    expect(prepareBatch('delete_records', { ids: ['google'] }, context({ google: synced }))[0].problem).toMatch(/Google Agenda/);
  });

  it('recusa entradas fora do formato antes de preparar qualquer item', () => {
    expect(() => prepareBatch('create_alarms', { items: [] }, context())).toThrow(/Valores inválidos|formato/);
  });
});
