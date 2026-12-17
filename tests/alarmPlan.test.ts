import { DateTime } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { type Calendar, freshEntry } from '../src/model';

const mocks = vi.hoisted(() => ({ calendars: [] as Calendar[], replacePlan: vi.fn(), entries: vi.fn(), display: vi.fn(), quick: vi.fn(() => [] as unknown[]),
  acknowledge: vi.fn(), context: vi.fn(), save: vi.fn(), reactivated: vi.fn(() => [] as string[]), notices: vi.fn(async () => [] as unknown[]), removeNotices: vi.fn() }));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => ({ replacePlan: mocks.replacePlan, reactivated: mocks.reactivated,
  quickAlarms: mocks.quick, acknowledgeQuickAlarms: mocks.acknowledge, eventNotices: mocks.notices, removeEventNotices: mocks.removeNotices }) }));
vi.mock('../src/storage', () => ({
  loadOverview: async () => ({ calendars: mocks.calendars, revision: 0 }), loadAlarmEntries: mocks.entries, loadDisplaySettings: mocks.display,
  loadEntryContext: mocks.context, saveEntry: mocks.save,
}));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); mocks.calendars = []; });

it('manda a soneca padrão do app em cada despertador, para a fila nativa juntar sonecas', async () => {
  vi.useFakeTimers({ now: DateTime.fromISO('2027-01-07T06:00', { zone: 'America/Sao_Paulo' }).toMillis(), toFake: ['Date'] });
  const day = '2027-01-07';
  mocks.entries.mockResolvedValue([{ ...freshEntry('a', null, day, 'alarm'), title: 'Acordar', startTime: '07:00', snooze: 5 }]);
  mocks.display.mockResolvedValue({ defaults: { alarm: { snooze: 7 } } });
  const { configureAlerts } = await import('../src/alarms/alarms');
  await configureAlerts();
  const jobs = JSON.parse(mocks.replacePlan.mock.calls[0][0]);
  expect(jobs.filter((job: { mode: string }) => job.mode === 'alarm')).toEqual(
    expect.arrayContaining([expect.objectContaining({ snooze: 5, groupSnooze: 7 })]));
  expect(jobs.every((job: { mode: string; groupSnooze?: number }) => job.mode !== 'alarm' || job.groupSnooze === 7)).toBe(true);
});

it('mantém válido o despertador desligado que toca mais uma vez hoje, até ele mudar', async () => {
  const off = { ...freshEntry('off', null, '2027-01-07', 'alarm'), startTime: '07:00', enabled: false };
  mocks.entries.mockResolvedValue([off, { ...off, id: 'outro' }]);
  mocks.reactivated.mockReturnValue(['off']);
  const { configureAlerts } = await import('../src/alarms/alarms');
  const signatures = async () => { await configureAlerts(); return JSON.parse(mocks.replacePlan.mock.lastCall![1]); };
  const first = await signatures();
  expect(Object.keys(first)).toEqual(['off']);
  mocks.entries.mockResolvedValue([{ ...off, title: 'Outro nome' }]);
  expect(await signatures()).toEqual(first);
  for (const changed of [{ ...off, startTime: '08:00' }, { ...off, enabled: true }]) {
    mocks.entries.mockResolvedValue([changed]);
    expect((await signatures()).off).not.toBe(first.off);
  }
  mocks.reactivated.mockReturnValue([]);
});

it('salva o despertador criado na notificação do evento antes do plano e só então o Android descarta o dele', async () => {
  const now = DateTime.fromISO('2027-01-07T06:00', { zone: 'America/Sao_Paulo' });
  vi.useFakeTimers({ now: now.toMillis(), toFake: ['Date'] });
  const event = { ...freshEntry('reuniao', null, '2027-01-07'), title: 'Reunião', zone: 'America/Sao_Paulo', startTime: '14:00', endTime: '15:00',
    mode: 'notification' as const, offsets: [120] };
  const start = +now.set({ hour: 14 });
  const request = (key: string, at: number) => ({ key, event: 'reuniao', start, minutes: 60, at });
  mocks.quick.mockReturnValue([request('novo', start - 3_600_000), request('salvo', start - 3_600_000), request('tocando', +now + 60_000)]);
  mocks.context.mockImplementation(async (id: string) => ({ entry: id === 'reuniao' || id === 'quick-salvo' ? event : undefined }));
  mocks.entries.mockResolvedValue([event]);
  mocks.display.mockResolvedValue({ defaults: { alarm: { snooze: 7 } } });
  const { configureAlerts, takeQuickAlarmsSaved } = await import('../src/alarms/alarms');
  await configureAlerts();
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.save.mock.calls[0][0]).toMatchObject({ id: 'quick-novo', kind: 'alarm', title: 'Reunião', frequency: 'none', snooze: 7, enabled: true });
  const saved = mocks.save.mock.calls[0][0];
  expect(+DateTime.fromISO(`${saved.startDay}T${saved.startTime}`)).toBe(start - 3_600_000);
  expect(mocks.acknowledge).toHaveBeenCalledWith(['novo', 'salvo']);
  expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(mocks.replacePlan.mock.invocationCallOrder[0]);
  expect(mocks.replacePlan.mock.invocationCallOrder[0]).toBeLessThan(mocks.acknowledge.mock.invocationCallOrder[0]);
  expect([takeQuickAlarmsSaved(), takeQuickAlarmsSaved()]).toEqual([true, false]);
  const [reminder] = JSON.parse(mocks.replacePlan.mock.calls[0][0]);
  expect(reminder).toMatchObject({ mode: 'notification', reminder: { start }, quickAlarm: { snooze: 7, groupSnooze: 7 } });
});

it('acha o despertador da notificação tocada: avulso, de compromisso, criado na notificação do evento ou já excluído', async () => {
  const now = DateTime.fromISO('2027-01-07T06:00', { zone: 'America/Sao_Paulo' });
  vi.useFakeTimers({ now: now.toMillis(), toFake: ['Date'] });
  const { alarmSource, newEventAlarm } = await import('../src/model');
  const { loadAlarm } = await import('../src/alarms/alarms');
  const clock = freshEntry('avulso', null, '2027-01-07', 'alarm');
  const event = { ...freshEntry('reuniao', 'agenda', '2027-01-07'), title: 'Reunião', mode: 'alarm' as const,
    alarms: [newEventAlarm('primary'), newEventAlarm('segundo')] };
  const saved = new Map([[clock.id, clock], [event.id, event]]);
  mocks.context.mockImplementation(async (id: string) => ({ entry: saved.get(id) }));
  mocks.save.mockImplementation(async (entry: typeof clock) => { saved.set(entry.id, entry); });
  mocks.entries.mockResolvedValue([]);
  const start = +now.set({ hour: 14 });
  mocks.quick.mockReturnValue([{ key: 'reuniao:1:60:2', event: 'reuniao', start, minutes: 60, at: start - 3_600_000 }]);
  expect(await loadAlarm('avulso')).toMatchObject({ entry: clock, alarm: { id: 'primary' } });
  expect(mocks.save).not.toHaveBeenCalled();
  for (const alarm of event.alarms) expect(await loadAlarm(alarmSource(event, alarm))).toEqual({ entry: event, alarm });
  expect(await loadAlarm('quick:reuniao:1:60:2')).toMatchObject({ entry: { id: 'quick-reuniao:1:60:2', kind: 'alarm' }, alarm: { id: 'primary' } });
  expect(await loadAlarm('reuniao:alarm:excluido')).toBeUndefined();
  expect(await loadAlarm('excluido')).toBeUndefined();
});

it('tira da barra só a notificação de evento excluído, concluído ou movido; renomear ou mexer em outro dia da série não tira', async () => {
  const at = (day: number, hour: number) => DateTime.fromObject({ year: 2027, month: 1, day, hour }, { zone: 'America/Sao_Paulo' });
  vi.useFakeTimers({ now: +at(7, 6), toFake: ['Date'] });
  const event = (id: string, hour: string) => ({ ...freshEntry(id, null, '2027-01-08'), zone: 'America/Sao_Paulo', startTime: `${hour}:00`, endTime: `${hour}:30` });
  const daily = { ...event('serie', '09'), startDay: '2027-01-01', endDay: '2027-01-01', frequency: 'daily' as const, completed: ['2027-01-07'] };
  const saved = new Map([{ ...event('renomeado', '09'), title: 'Outro nome' }, event('movido', '11'), daily].map(entry => [entry.id, entry]));
  const aniversario = { ...freshEntry('aniversario', null, '2027-01-12'), zone: 'America/Sao_Paulo', allDay: true };
  saved.set('aniversario', aniversario);
  const notice = (source: string, start: DateTime, tag = source) => ({ tag, source, start: +start });
  mocks.notices.mockResolvedValue([notice('renomeado', at(8, 9)), notice('movido', at(8, 9)), notice('excluido', at(8, 9)),
    notice('serie', at(7, 9), 'concluido'), notice('serie', at(8, 9), 'amanha'), notice('aniversario', at(12, 0))]);
  mocks.context.mockImplementation(async (id: string) => ({ entry: saved.get(id) }));
  mocks.quick.mockReturnValue([]);
  mocks.entries.mockResolvedValue([]);
  const { configureAlerts } = await import('../src/alarms/alarms');
  await configureAlerts();
  expect(mocks.removeNotices.mock.calls).toEqual([[['movido', 'excluido', 'concluido']]]);
});

it('agenda sem notificações cala só os avisos dela, tira da barra os que já estavam e mantém os despertadores e a soneca', async () => {
  const zone = 'America/Sao_Paulo';
  vi.useFakeTimers({ now: +DateTime.fromISO('2027-01-07T06:00', { zone }), toFake: ['Date'] });
  const agenda = (id: string, notify?: boolean): Calendar => ({ id, name: id, color: '#fff', mode: 'silent', visible: true, notify });
  const event = (id: string, calendarId: string) => ({ ...freshEntry(id, calendarId, '2027-01-08'), zone, mode: 'notification' as const, offsets: [30] });
  const entries = [event('aviso', 'trabalho'), { ...event('desperta', 'trabalho'), mode: 'alarm' as const, notifyWithAlarm: true, alarmNoticeOffset: null },
    event('outro', 'pessoal')];
  mocks.entries.mockResolvedValue(entries);
  mocks.quick.mockReturnValue([]);
  mocks.context.mockImplementation(async (id: string) => ({ entry: entries.find(entry => entry.id === id) }));
  mocks.notices.mockResolvedValue(entries.map(entry => ({ tag: entry.id, source: entry.id, start: +DateTime.fromISO(`2027-01-08T${entry.startTime}`, { zone }) })));
  const { configureAlerts } = await import('../src/alarms/alarms');
  const plan = async (notify?: boolean) => {
    mocks.calendars = [agenda('trabalho', notify), agenda('pessoal')];
    await configureAlerts();
    const [jobs, signatures] = mocks.replacePlan.mock.lastCall!.slice(0, 2).map(value => JSON.parse(value));
    return { jobs: jobs.map((job: { source: string; mode: string }) => `${job.source}:${job.mode}`).sort(), signatures };
  };
  const before = await plan();
  expect(before.jobs).toEqual(['aviso:notification', 'desperta:alarm', 'desperta:notification', 'outro:notification']);
  expect(mocks.removeNotices).not.toHaveBeenCalled();
  const off = await plan(false);
  expect(off.jobs).toEqual(['desperta:alarm', 'outro:notification']);
  expect(off.signatures).toEqual({ desperta: before.signatures.desperta, outro: before.signatures.outro });
  expect(mocks.removeNotices.mock.calls).toEqual([[['aviso', 'desperta']]]);
  expect(await plan(true)).toEqual(before);
});
