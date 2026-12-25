import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeAction, previewEdit } from '../src/assistant/actions';
import { emptyUsage } from '../src/assistant/history';
import { prepareBatch, type BatchItem, type BatchTool } from '../src/assistant/batch';
import type { GoogleEvent } from '../src/googleCalendar/types';
import { projectGoogleCalendar } from '../src/googleCalendar/projection';
import { freshEntry, occurrences, type Calendar, type Entry } from '../src/model';
import { parseCalendarFile } from '../src/model/calendarImport';
import { occurrenceDraft, recurringOccurrence } from '../src/model/recurringEvents';
import { creationDefaults } from '../src/settings/creationDefaults';

/** What a proposal approved in the chat leaves in the database, item by item. */

vi.mock('expo-sqlite', () => import('../server/phone/sqlite'));
vi.mock('expo-file-system', () => import('../server/phone/files'));

const zone = 'America/Sao_Paulo';
const scope = { profile: 'teste', account: 'openrouter' };
const local: Calendar = { id: 'local', name: 'Pessoal', mode: 'silent', color: '#ffffff', visible: true };
const folders: string[] = [];
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-03-01T06:00:00-03:00') }); });
afterEach(() => { vi.useRealTimers(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

async function life() {
  vi.resetModules();
  const folder = mkdtempSync(join(tmpdir(), 'life-assistente-'));
  folders.push(folder);
  (await import('expo-sqlite') as unknown as typeof import('../server/phone/sqlite')).useDatabaseFolder(folder);
  const storage = await import('../src/storage');
  await storage.saveCalendar(local);
  let made = 0;
  const records = async (...ids: string[]) => storage.loadAssistantRecords(ids);
  return {
    storage, records,
    /** The proposals the model asks for, as the chat prepares them. */
    async prepare(...asks: [BatchTool, Record<string, unknown>][]) {
      const { calendars } = await storage.loadOverview();
      const ids = asks.flatMap(([, input]) => (input.ids as string[] | undefined) ?? (input.items as { id?: string; alarms?: { copyFrom?: string }[] }[])
        .flatMap(item => [item.id, ...(item.alarms ?? []).map(alarm => alarm.copyFrom)].filter(id => id !== undefined)));
      const context = { now: DateTime.local({ zone }), calendars, defaults: creationDefaults(), newId: () => `novo-${++made}`, records: await records(...ids) };
      const items = asks.flatMap(([tool, input]) => prepareBatch(tool, input, context));
      const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
      await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: 'Proposta', batch: { state: 'pending', items } });
      return { items, async approve(indexes = items.map((_, index) => index)) {
        const { batch } = await storage.resolveAssistantBatch(scope, pending.id, indexes) as unknown as { batch: { items: BatchItem[] } };
        return batch.items.map(item => item.outcome);
      } };
    },
    async agenda(from = '2027-03-01', to = '2027-03-23') {
      const entries = await storage.loadEntriesBetween(from, to, (await storage.loadOverview()).revision);
      return entries.flatMap(entry => occurrences(entry, DateTime.fromISO(from, { zone }), DateTime.fromISO(to, { zone })))
        .map(item => item.start.setZone(zone).toFormat('dd/MM HH:mm')).sort();
    },
  };
}

const event = (id: string, day: string, start: string, end: string, extra: Partial<Entry> = {}): Entry =>
  ({ ...freshEntry(id, 'local', day), zone, title: id, startDay: day, endDay: day, startTime: start, endTime: end, ...extra });
const alarm = (id: string, day: string, time: string): Entry =>
  ({ ...freshEntry(id, null, day, 'alarm'), zone, title: id, startDay: day, endDay: day, startTime: time, endTime: time, alarmTime: time, frequency: 'none' });

/** Approves the proposal of one commitment as its card shows it, with `edit` changed in "Editar proposta". Gives what the card showed. */
const approveProposal = async (storage: Awaited<ReturnType<typeof life>>['storage'], reach: 'this' | 'following' | 'all', input: Record<string, unknown>, edit?: Partial<Entry>) => {
  const now = DateTime.local({ zone });
  const action = makeAction('event', 'edit', { ...input, recurrenceScope: reach }, 'sem uso', now);
  const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
  await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'complete', text: 'Proposta', action: { ...action, state: 'pending' } });
  const [{ entry, revision, occurrenceDay, occurrenceKey }] = (await storage.loadAssistantTargets(action)).items;
  const approval = { targetId: entry.id, targetRevision: revision, scope: reach, occurrenceDay, occurrenceKey };
  const next = previewEdit(action, entry, undefined, approval, now, local);
  await storage.resolveAssistantAction(scope, pending.id, { ...approval, editSnapshot: JSON.stringify(next),
    ...(edit && { edited: { entry: { ...next, ...edit }, keepImportedRepeat: true } }) }, `mudado-${pending.id}`);
  return next;
};

it('muda o horário da série inteira sem trazer de volta o dia tirado nem soltar o dia mudado à parte', async () => {
  const { storage, prepare, agenda, records } = await life();
  const at = (day: string) => +DateTime.fromISO(`${day}T07:00`, { zone });
  await storage.saveEntry(event('academia', '2027-03-01', '07:00', '08:00', { frequency: 'weekly', weekdays: [1], recurrenceRange: { excluded: [at('2027-03-08'), at('2027-03-15')] } }));
  await storage.saveEntry(event('mudada', '2027-03-15', '10:00', '11:00', { icalParentId: 'academia', recurrenceId: at('2027-03-15'), offsets: [45] }));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:aula', 'DTSTART;TZID=America/Sao_Paulo:20270302T100000',
    'DTEND;TZID=America/Sao_Paulo:20270302T110000', 'RRULE:FREQ=WEEKLY;BYDAY=TU', 'SUMMARY:Aula', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const [imported] = parseCalendarFile('aulas.ics', new TextEncoder().encode(ics));
  await storage.saveCalendar(imported.calendar);
  const [aula] = imported.groups[0];
  await storage.saveEntry(aula);
  expect(await agenda()).toEqual(['01/03 07:00', '02/03 10:00', '09/03 10:00', '15/03 10:00', '16/03 10:00', '22/03 07:00']);
  const { approve } = await prepare(['update_events', { items: [{ id: 'academia', startTime: '14:00' }, { id: aula.id, startTime: '16:00' }] }]);
  expect(await approve()).toMatchObject([{ state: 'applied' }, { state: 'applied' }]);
  expect(await agenda()).toEqual(['01/03 14:00', '02/03 16:00', '09/03 16:00', '15/03 17:00', '16/03 16:00', '22/03 14:00']);
  expect((await records('mudada')).get('mudada')!.entry).toMatchObject({ icalParentId: 'academia', offsets: [45] });
});

it.each(['no lote', 'na proposta de um compromisso'])('muda a parte nova de uma série dividida a partir do dia em que ela começa, %s', async way => {
  const { storage, prepare, agenda } = await life();
  const series = event('natação', '2027-03-01', '07:00', '08:00', { frequency: 'daily' });
  const occurrence = recurringOccurrence(series, '2027-03-08')!;
  await storage.saveEntry(series);
  await storage.changeRecurringEvent({ series, original: series, occurrence, scope: 'following', newId: 'nova', edited: { ...occurrenceDraft(series, occurrence), title: 'Nova' } });
  const changes = { startDay: '2027-03-15', frequency: 'weekly', weekdays: [1, 3] } as const;
  if (way === 'no lote') {
    const { items, approve } = await prepare(['update_events', { items: [{ id: 'nova', ...changes }] }]);
    expect(items[0]!.changes).toContain('Início: 2027-03-08 → 2027-03-15');
    expect(await approve()).toMatchObject([{ state: 'applied' }]);
  } else expect(await approveProposal(storage, 'all', { targetTitle: 'Nova', ...changes })).toMatchObject({ startDay: '2027-03-15' });
  expect((await agenda()).slice(6)).toEqual(['07/03 07:00', '15/03 07:00', '17/03 07:00', '22/03 07:00']);
});

it('salva a proposta editada de um dia da série levado para depois do fim dela, ou para outra semana do mês', async () => {
  const { storage, agenda } = await life();
  await storage.saveEntry(event('aula', '2027-03-01', '10:00', '11:00', { frequency: 'weekly', weekdays: [1], until: '2027-03-15' }));
  await storage.saveEntry(event('reunião', '2027-03-09', '15:00', '16:00', { frequency: 'monthly', monthlyWeek: 2 }));
  await approveProposal(storage, 'this', { targetTitle: 'aula', targetDay: '2027-03-15', startDay: '2027-03-17' }, { startTime: '09:00' });
  await approveProposal(storage, 'this', { targetTitle: 'reunião', targetDay: '2027-03-09', startDay: '2027-03-18' }, { startTime: '14:00' });
  expect(await agenda()).toEqual(['01/03 10:00', '08/03 10:00', '17/03 09:00', '18/03 14:00']);
});

it.each(['no lote', 'na proposta de um compromisso', 'na proposta editada'])('muda a série encurtada sem ela passar de onde termina, e o fim anda junto quando ela muda de dia, %s', async way => {
  const { storage, prepare, agenda } = await life();
  const series = event('curso', '2027-03-01', '07:00', '08:00', { frequency: 'daily' });
  await storage.saveEntry(series);
  await storage.changeRecurringEvent({ series, original: series, occurrence: recurringOccurrence(series, '2027-03-05')!, scope: 'following' });
  const ask = async (changes: Record<string, unknown>) => way === 'no lote' ? (await prepare(['update_events', { items: [{ id: 'curso', ...changes }] }])).approve()
    : approveProposal(storage, 'all', { targetTitle: 'curso', ...changes }, way === 'na proposta editada' ? { location: 'Sala 2' } : undefined);
  await ask({ startTime: '09:00' });
  expect(await agenda()).toEqual(['01/03 09:00', '02/03 09:00', '03/03 09:00', '04/03 09:00']);
  await ask({ startDay: '2027-03-08' });
  expect(await agenda()).toEqual(['08/03 09:00', '09/03 09:00', '10/03 09:00', '11/03 09:00']);
});

it('com outra repetição, a série termina no dia em que terminava, mesmo mudando também de dia', async () => {
  const { storage, agenda } = await life();
  await storage.saveEntry(event('curso', '2027-03-01', '07:00', '08:00', { frequency: 'weekly', weekdays: [1, 3], until: '2027-03-10' }));
  await approveProposal(storage, 'following', { targetTitle: 'curso', targetDay: '2027-03-03', startDay: '2027-03-04', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5] });
  expect(await agenda()).toEqual(['01/03 07:00', '04/03 07:00', '05/03 07:00', '08/03 07:00', '09/03 07:00', '10/03 07:00']);
});

it('não salva um despertador que já passou nem apaga o avulso que ia para um compromisso que não mudou', async () => {
  const { storage, prepare, records } = await life();
  const consulta = event('consulta', '2027-03-03', '15:00', '16:00');
  for (const entry of [consulta, alarm('sair', '2027-03-03', '14:00'), alarm('ligar', '2027-03-01', '18:00')]) await storage.saveEntry(entry);
  const { approve } = await prepare(
    ['delete_records', { ids: ['sair'] }],
    ['update_events', { items: [{ id: 'consulta', alarms: [{ copyFrom: 'sair', offset: 60 }] }] }],
    ['create_alarms', { items: [{ title: 'Remédio', startTime: '14:00', weekdays: [] }] }],
    ['update_alarms', { items: [{ id: 'ligar', startTime: '14:00' }] }]);
  await storage.saveEntry({ ...consulta, location: 'Endereço novo' });
  vi.setSystemTime(new Date('2027-03-01T14:05:00-03:00'));
  expect(await approve()).toEqual([
    { state: 'skipped', message: expect.stringMatching(/Mantido/) }, { state: 'failed', message: expect.stringMatching(/mudou depois/) },
    { state: 'failed', message: expect.stringMatching(/já passou/) }, { state: 'failed', message: expect.stringMatching(/já passou/) },
  ]);
  const after = await records('consulta', 'sair', 'ligar');
  expect(after.get('ligar')!.entry).toMatchObject({ startTime: '18:00', enabled: true });
  expect((await storage.loadStandaloneAlarms()).map(item => item.id).sort()).toEqual(['ligar', 'sair']);
  // With the commitment changed in the same approval, the alarm leaves its old place whatever the order of the items.
  const again = await prepare(['delete_records', { ids: ['sair'] }], ['update_events', { items: [{ id: 'consulta', alarms: [{ copyFrom: 'sair', offset: 60 }] }] }]);
  expect(await again.approve()).toMatchObject([{ state: 'applied' }, { state: 'applied' }]);
  expect((await records('consulta', 'sair')).has('sair')).toBe(false);
  expect((await records('consulta')).get('consulta')!.entry.alarms).toHaveLength(1);
});

it('mantém o avulso quando o compromisso que ficaria com ele foi bloqueado na proposta', async () => {
  const { storage, prepare, records } = await life();
  for (const entry of [event('consulta', '2027-03-03', '15:00', '16:00'), alarm('sair', '2027-03-03', '14:00')]) await storage.saveEntry(entry);
  const { items, approve } = await prepare(
    ['update_events', { items: [{ id: 'consulta', wake: true, alarms: [{ copyFrom: 'sair', offset: 60 }] }] }],
    ['delete_records', { ids: ['sair'] }]);
  expect(items[0].problem).toMatch(/apenas uma opção/);
  expect(await approve([1])).toMatchObject([{ state: 'skipped' }, { state: 'skipped', message: expect.stringMatching(/Mantido/) }]);
  expect((await records('sair')).has('sair')).toBe(true);
  // Asked for twice, one edit already brings the alarm: the standalone one goes.
  const take = { id: 'consulta', alarms: [{ copyFrom: 'sair', offset: 60 }] };
  const twice = await prepare(['update_events', { items: [take, take] }], ['delete_records', { ids: ['sair'] }]);
  expect(await twice.approve([0, 2])).toMatchObject([{ state: 'applied' }, { state: 'skipped' }, { state: 'applied' }]);
  expect((await records('sair')).has('sair')).toBe(false);
});

it('guarda o que já se sabe do custo quando falta o preço de uma chamada', async () => {
  const { storage } = await life();
  const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [] });
  const save = (total: number | null, known?: number) => storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'error', text: '',
    cost: { model: 'm', effort: null, steps: 2, usage: { ...emptyUsage, cost: total }, total, known } });
  await save(0.9);
  expect(await storage.assistantCostRecord(scope)).toMatchObject([{ total: 0.9, partial: 0 }]);
  await save(null, 0.9);
  expect(await storage.assistantCostRecord(scope)).toMatchObject([{ total: 0.9, partial: 1 }]);
  expect(await storage.chatCost(scope)).toEqual({ total: 0.9, unknown: 1 });
  await storage.clearAssistantChat(scope);
  expect(await storage.assistantCostRecord(scope)).toMatchObject([{ total: 0.9 }]);
});

it('liga o despertador de uma série do Google também no dia que o Google guarda à parte', async () => {
  const { storage, prepare, records } = await life();
  const source = { id: 'time@exemplo.com', summary: 'Time', timeZone: zone, accessRole: 'owner' as const, defaultReminders: [] };
  const time = (day: string, hour: string) => ({ dateTime: `2027-03-${day}T${hour}:00-03:00`, timeZone: zone });
  const events: GoogleEvent[] = [
    { id: 'daily', iCalUID: 'daily@x', status: 'confirmed', summary: 'Daily', start: time('02', '09:00'), end: time('02', '09:30'), recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'] },
    { id: 'daily_20270309T120000Z', iCalUID: 'daily@x', status: 'confirmed', summary: 'Daily', recurringEventId: 'daily', originalStartTime: time('09', '09:00'),
      start: time('09', '11:00'), end: time('09', '11:30') },
  ];
  const { calendar, entries } = projectGoogleCalendar(source, events);
  await storage.saveGoogleSource({ id: source.id, email: 'eu@exemplo.com', rank: 1, token: 'cursor' }, calendar, { events, entries });
  const [series, apart] = [entries.find(entry => entry.icalSeries)!, entries.find(entry => entry.icalParentId)!];
  const { approve } = await prepare(['update_events', { items: [{ id: series.id, wake: true, alarmOffset: 20 }] }]);
  expect(await approve()).toMatchObject([{ state: 'applied' }]);
  const saved = await records(series.id, apart.id);
  for (const { id } of [series, apart]) expect(saved.get(id)!.entry).toMatchObject({ mode: 'alarm', alarmOffset: 20 });
});

it('conta ao modelo o lote aprovado numa resposta que terminou em erro', async () => {
  const { storage } = await life();
  const items: BatchItem[] = [{ operation: 'create', kind: 'alarm', entry: alarm('Remédio', '2027-03-01', '14:00') }];
  const file = { kind: 'image' as const, key: 'foto.jpg', name: 'foto.jpg', mime: 'image/jpeg', size: 10 };
  const { pending } = await storage.startChatTurn(scope, { role: 'user', text: 'Pedido', attachments: [file] });
  await storage.updateChatReply(scope, { id: pending.id, role: 'assistant', status: 'error', text: '', error: 'A conexão caiu.', batch: { state: 'pending', items } });
  const heard = async () => (await storage.chatContext(scope, Number.MAX_SAFE_INTEGER)).recent.map(message => message.role);
  expect(await heard()).toEqual(['user']);
  await storage.resolveAssistantBatch(scope, pending.id, [0]);
  expect(await heard()).toEqual(['user', 'assistant']);
  expect(await storage.attachmentsInUse()).toEqual(new Set(['foto.jpg']));
});
