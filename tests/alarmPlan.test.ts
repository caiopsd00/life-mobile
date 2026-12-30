import { DateTime, Settings } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { type Calendar, freshEntry } from '../core/model';
import { occurrenceDraft, planRecurringChange, recurringOccurrence } from '../core/model/recurringEvents';
import { builtInDefaults } from '../core/settings/creationDefaults';
import { runWith } from './support/device';

const mocks = vi.hoisted(() => ({ calendars: [] as Calendar[], replacePlan: vi.fn(), entries: vi.fn(), display: vi.fn(), quick: vi.fn(() => [] as unknown[]),
  acknowledge: vi.fn(), context: vi.fn(), save: vi.fn(), reactivated: vi.fn(() => [] as string[]), held: vi.fn(() => [] as unknown[]), dispensed: vi.fn(() => [] as unknown[]), restore: vi.fn(), notices: vi.fn(async () => [] as unknown[]), removeNotices: vi.fn(),
  updateNotices: vi.fn(), dismissals: vi.fn(() => [] as unknown[]) }));
runWith({ alarms: { replacePlan: mocks.replacePlan, reactivated: mocks.reactivated, heldRings: mocks.held, dispensed: mocks.dispensed, restoreDispensed: mocks.restore,
  quickAlarms: mocks.quick, acknowledgeQuickAlarms: mocks.acknowledge, eventNotices: mocks.notices, removeEventNotices: mocks.removeNotices,
  updateEventNotices: mocks.updateNotices, dismissals: mocks.dismissals } });
vi.mock('../core/storage', () => ({
  loadOverview: async () => ({ calendars: mocks.calendars, revision: 0 }), loadAlarmEntries: mocks.entries, keepAlarmEntries: () => undefined, loadDisplaySettings: mocks.display,
  loadEntryContext: mocks.context, saveEntry: mocks.save, readHanded: async () => [], loadAlarmOrders: async () => [],
}));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); mocks.calendars = []; });

it('manda a soneca padrão do app em cada despertador, para a fila nativa juntar sonecas', async () => {
  vi.useFakeTimers({ now: DateTime.fromISO('2027-01-07T06:00', { zone: 'America/Sao_Paulo' }).toMillis(), toFake: ['Date'] });
  const day = '2027-01-07';
  mocks.entries.mockResolvedValue([{ ...freshEntry('a', null, day, 'alarm'), title: 'Acordar', startTime: '07:00', snooze: 5 }]);
  mocks.display.mockResolvedValue({ defaults: { alarm: { snooze: 7 } } });
  const { configureAlerts } = await import('../core/alarms/alarms');
  await configureAlerts();
  const jobs = JSON.parse(mocks.replacePlan.mock.calls[0][0]);
  expect(jobs.filter((job: { mode: string }) => job.mode === 'alarm')).toEqual(
    expect.arrayContaining([expect.objectContaining({ snooze: 5, groupSnooze: 7 })]));
  expect(jobs.every((job: { mode: string; groupSnooze?: number }) => job.mode !== 'alarm' || job.groupSnooze === 7)).toBe(true);
});

it('a soneca e o toque deslocado só caem quando o próprio toque deixa de existir, nunca por uma mudança em outro dia', async () => {
  const zone = 'America/Sao_Paulo';
  const at = (day: string, time = '07:00') => DateTime.fromISO(`${day}T${time}`, { zone }).toMillis();
  vi.useFakeTimers({ now: at('2027-01-07', '07:05'), toFake: ['Date'] });
  const daily = { ...freshEntry('acordar', null, '2027-01-04', 'alarm'), zone, startTime: '07:00', frequency: 'daily' as const };
  // Today's ring is in snooze, and Saturday's was moved to another time.
  const [today, saturday] = [at('2027-01-07'), at('2027-01-09')];
  mocks.held.mockReturnValue([{ source: 'acordar', at: today + 660_000, original: today }, { source: 'acordar', at: saturday + 3_600_000, original: saturday, postponedFrom: saturday }]);
  mocks.display.mockResolvedValue(undefined);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const verdicts = async (...entries: unknown[]) => { mocks.entries.mockResolvedValue(entries); await configureAlerts(); return Object.values(JSON.parse(mocks.replacePlan.mock.lastCall![5])).map(ring => typeof ring === 'object'); };
  expect(await verdicts(daily)).toEqual([true, true]);
  expect(await verdicts({ ...daily, skipDay: '2027-01-08 2027-01-10', alarmNoticeOffset: 30, title: 'Outro nome' })).toEqual([true, true]);
  // Saved again after today's time, it only starts tomorrow; paused from Friday on, the moved ring is judged by its new time.
  expect(await verdicts({ ...daily, startDay: '2027-01-08', endDay: '2027-01-08', alarmPause: { startDay: '2027-01-08' } })).toEqual([true, true]);
  expect(await verdicts({ ...daily, skipDay: '2027-01-09' })).toEqual([true, false]);
  expect(await verdicts({ ...daily, frequency: 'weekly' as const, weekdays: [1, 2, 3, 4, 5] })).toEqual([true, false]);
  expect(await verdicts({ ...daily, startTime: '07:30' })).toEqual([false, false]);
  expect(await verdicts()).toEqual([]);
  // The same for a commitment's alarm, 30 minutes before: another day of the series changed in Google, or this one was completed.
  const series = { ...freshEntry('aula', null, '2027-01-04'), zone, startTime: '07:30', endTime: '08:30', icalSeries: true, mode: 'alarm' as const, alarmOffset: 30,
    icalSchedule: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=America/Sao_Paulo:20270104T073000\r\nDTEND;TZID=America/Sao_Paulo:20270104T083000\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR' };
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  const without = (day: string) => ({ ...series, icalSchedule: series.icalSchedule.replace('END:VEVENT', `EXDATE;TZID=America/Sao_Paulo:${day}T073000\r\nEND:VEVENT`) });
  expect([await verdicts(series), await verdicts(without('20270108')), await verdicts(without('20270107')), await verdicts({ ...series, completed: ['2027-01-07'] })]).toEqual([[true], [true], [false], [false]]);
  // "Reativar hoje" counts even with the alarm off or that day dismissed, until its time changes.
  mocks.held.mockReturnValue([{ source: 'acordar', at: today + 7_200_000, original: today, postponedFrom: today, again: true }]);
  const off = { ...daily, enabled: false, skipDay: '2027-01-07' };
  expect([await verdicts(off), await verdicts({ ...off, enabled: true }), await verdicts({ ...off, startTime: '08:00' })]).toEqual([[true], [true], [false]]);
  mocks.held.mockReturnValue([]);
});

it('depois de uma viagem, a soneca e o toque deslocado do despertador avulso continuam, com o próximo na hora de lá', async () => {
  const [home, away] = ['America/Sao_Paulo', 'Europe/Lisbon'];
  const today = DateTime.fromISO('2027-01-07T07:00', { zone: home }).toMillis();
  vi.useFakeTimers({ now: today + 300_000, toFake: ['Date'] });
  // The database already gives the alarm in the zone where the phone is now.
  const alarm = { ...freshEntry('acordar', null, '2027-01-04', 'alarm'), zone: away, startTime: '07:00', frequency: 'daily' as const };
  mocks.held.mockReturnValue([{ source: 'acordar', at: today + 600_000, original: today, zone: home }]);
  mocks.entries.mockResolvedValue([alarm]);
  mocks.display.mockResolvedValue(undefined);
  const { configureAlerts } = await import('../core/alarms/alarms');
  await configureAlerts();
  const [jobs, held] = [0, 5].map(index => JSON.parse(mocks.replacePlan.mock.lastCall![index]));
  expect(held).toMatchObject({ [`acordar@${today}`]: { at: today } });
  expect(jobs.find((job: { mode: string }) => job.mode === 'alarm')).toMatchObject({ zone: away, at: DateTime.fromISO('2027-01-08T07:00', { zone: away }).toMillis() });
  mocks.held.mockReturnValue([]);
});

it('a soneca e a dispensa seguem o próprio toque quando a edição da série muda o nome e a identidade dele', async () => {
  const zone = 'America/Sao_Paulo';
  const at = (day: string, time = '07:00') => DateTime.fromISO(`${day}T${time}`, { zone }).toMillis();
  vi.useFakeTimers({ now: at('2027-01-07', '07:05'), toFake: ['Date'] });
  const series = { ...freshEntry('aula', null, '2027-01-04'), title: 'Aula', zone, startTime: '07:30', endTime: '08:30', mode: 'alarm' as const, alarmOffset: 30, frequency: 'daily' as const };
  const occurrence = recurringOccurrence(series, '2027-01-08')!;
  const [longer] = planRecurringChange({ series, original: series, occurrence, scope: 'all', edited: { ...occurrenceDraft(series, occurrence), title: 'Aula longa', endTime: '09:00' } }, []).updates;
  const [today, tomorrow] = [at('2027-01-07'), at('2027-01-08')];
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  mocks.dispensed.mockReturnValue([{ source: 'aula', at: tomorrow }]);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const planned = async (entry: unknown) => {
    mocks.entries.mockResolvedValue([entry]);
    await configureAlerts();
    const [jobs, , , , , held] = mocks.replacePlan.mock.lastCall!.map(value => typeof value === 'string' ? JSON.parse(value) : value);
    expect(held).toMatchObject({ [`aula@${today}`]: { title: (entry as { title: string }).title, at: today }, [`aula@${tomorrow}`]: { at: tomorrow } });
    // Android drops the dismissed ring from the plan by this identity.
    const { id } = jobs.find((job: { mode: string; at: number }) => job.mode === 'alarm' && job.at === tomorrow);
    expect(held[`aula@${tomorrow}`].id).toBe(id);
    return id;
  };
  expect(await planned(series)).not.toBe(await planned(longer));
  mocks.held.mockReturnValue([]);
  mocks.dispensed.mockReturnValue([]);
});

it('a ocorrência que se separa da série leva a soneca, o toque deslocado e a dispensa dela, enquanto toca na mesma hora', async () => {
  const zone = 'America/Sao_Paulo';
  const at = (day: string, time: string) => DateTime.fromISO(`${day}T${time}`, { zone }).toMillis();
  vi.useFakeTimers({ now: at('2027-01-07', '07:05'), toFake: ['Date'] });
  const aula = { ...freshEntry('aula', null, '2027-01-04'), zone, startTime: '07:30', endTime: '08:30', mode: 'alarm' as const, alarmOffset: 30 };
  const [today, tomorrow] = [at('2027-01-07', '07:00'), at('2027-01-08', '07:00')];
  const starts = [today, tomorrow].map(ring => ring + 30 * 60_000);
  const series = { ...aula, frequency: 'daily' as const, recurrenceRange: { excluded: starts } };
  const apart = { ...aula, id: 'sala-2', title: 'Aula na sala 2', startDay: '2027-01-07', endDay: '2027-01-07', icalParentId: 'aula', recurrenceId: starts[0]! };
  const next = { ...apart, id: 'amanha', startDay: '2027-01-08', endDay: '2027-01-08', recurrenceId: starts[1]! };
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  mocks.dispensed.mockReturnValue([{ source: 'aula', at: tomorrow }]);
  mocks.display.mockResolvedValue(undefined);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const verdicts = async (...entries: unknown[]) => {
    mocks.entries.mockResolvedValue(entries);
    await configureAlerts();
    const [jobs, , , , , held] = mocks.replacePlan.mock.lastCall!.map(value => typeof value === 'string' ? JSON.parse(value) : value);
    return { jobs, held };
  };
  const { jobs, held } = await verdicts(series, apart, next);
  expect(held).toMatchObject({ [`aula@${today}`]: { source: 'sala-2', title: 'Aula na sala 2', at: today }, [`aula@${tomorrow}`]: { source: 'amanha', at: tomorrow } });
  // One turned off today, already past, is told apart only for "Desativados" to name it after its alarm of now.
  mocks.held.mockReturnValue([]);
  mocks.dismissals.mockReturnValue([{ source: 'aula', original: today, at: today }, { source: 'sala-2', original: today, at: today }]);
  expect((await verdicts(series, apart, next)).held).toMatchObject({ [`aula@${today}`]: { source: 'sala-2' }, [`aula@${tomorrow}`]: { source: 'amanha' } });
  mocks.dismissals.mockReturnValue([]);
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  // Android knows the dismissed one by the very identity the plan gives it.
  expect(jobs.find((job: { source: string }) => job.source === 'amanha').id).toBe(held[`aula@${tomorrow}`].id);
  // Moved, without the alarm, with it off, or another day of the series brought to that time: it is no longer that ring.
  for (const change of [{ startTime: '09:30', endTime: '10:30' }, { mode: 'notification' as const }, { alarmEnabled: false, notifyWithAlarm: true }, { recurrenceId: starts[1]! }]) {
    expect((await verdicts(series, { ...apart, ...change })).held).toEqual({ [`aula@${today}`]: false });
  }
  mocks.held.mockReturnValue([]);
  mocks.dispensed.mockReturnValue([]);
});

it('dividida a série e fechado o Life antes do plano, a soneca vai para a parte nova pelo que os registros dizem', async () => {
  const zone = 'America/Sao_Paulo';
  const at = (day: string, time: string) => DateTime.fromISO(`${day}T${time}`, { zone }).toMillis();
  vi.useFakeTimers({ now: at('2027-01-07', '07:05'), toFake: ['Date'] });
  const series = { ...freshEntry('aula', null, '2027-01-04'), title: 'Aula', zone, startTime: '07:30', endTime: '08:30', mode: 'alarm' as const, alarmOffset: 30, frequency: 'daily' as const };
  const occurrence = recurringOccurrence(series, '2027-01-07')!;
  const divided = (edited: object) => planRecurringChange({ series, original: series, occurrence, scope: 'following', newId: 'natacao',
    edited: { ...occurrenceDraft(series, occurrence), title: 'Natação', ...edited } }, []).updates;
  const today = at('2027-01-07', '07:00');
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  mocks.display.mockResolvedValue(undefined);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const verdict = async (entries: unknown[]) => { mocks.entries.mockResolvedValue(entries); await configureAlerts(); return JSON.parse(mocks.replacePlan.mock.lastCall![5])[`aula@${today}`]; };
  const [ended, next] = divided({});
  expect(await verdict([ended, next])).toMatchObject({ source: 'natacao', title: 'Natação' });
  // On its way to Google, the new part is a series of its own, and the old one still says which it is.
  const { recurrenceRange: _range, ...sent } = { ...next, startDay: '2027-01-07', endDay: '2027-01-07' };
  expect(await verdict([{ ...ended, googlePush: { after: ['natacao'] } }, sent])).toMatchObject({ source: 'natacao' });
  // Another series at the same time, or a new part that begins on another day, does not have that ring.
  expect([await verdict([ended, sent]), await verdict(divided({ startDay: '2027-01-08', endDay: '2027-01-08' }))]).toEqual([false, false]);
  // With the Life still open, the part it knows of comes before one of another series divided at the same moment.
  const { takeOver } = await import('../core/shared/takenOver');
  takeOver('natacao', ['aula']);
  expect(await verdict([{ ...next, id: 'pilates', title: 'Pilates' }, ended, next])).toMatchObject({ source: 'natacao' });
  mocks.held.mockReturnValue([]);
});

it('a soneca segue depois de o compromisso acabar, e só Finalizado a cala, também a que está tocando, e só naquele dia da série', async () => {
  const zone = 'America/Sao_Paulo';
  const at = (day: string) => DateTime.fromISO(`${day}T07:00`, { zone }).toMillis();
  vi.useFakeTimers({ now: at('2027-01-07') + 300_000, toFake: ['Date'] });
  const series = { ...freshEntry('aula', null, '2027-01-04'), zone, startTime: '07:30', endTime: '08:30', mode: 'alarm' as const, notifyWithAlarm: true, alarmOffset: 30, alarmNoticeOffset: null, frequency: 'daily' as const };
  const today = at('2027-01-07');
  mocks.held.mockReturnValue([{ source: 'aula', at: today + 660_000, original: today }]);
  mocks.display.mockResolvedValue(undefined);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const plan = async (entry: unknown) => {
    mocks.entries.mockResolvedValue([entry]);
    await configureAlerts();
    const [jobs, , , , , held] = mocks.replacePlan.mock.lastCall!.map(value => typeof value === 'string' ? JSON.parse(value) : value);
    return { days: (mode: string) => jobs.filter((job: { mode: string }) => job.mode === mode).map((job: { at: number }) => DateTime.fromMillis(job.at, { zone }).toISODate()), waits: held[`aula@${today}`]?.source ?? held[`aula@${today}`] };
  };
  const done = await plan({ ...series, occurrenceStatuses: { '2027-01-07': 'done', '2027-01-08': 'done' } });
  expect([done.waits, done.days('alarm')[0], done.days('notification')[0]]).toEqual(['finished', '2027-01-09', '2027-01-09']);
  const doing = await plan({ ...series, occurrenceStatuses: { '2027-01-07': 'inProgress' } });
  expect([doing.waits, doing.days('alarm')[0]]).toEqual(['aula', '2027-01-08']);
  // The whole of an endless series: only the day marked otherwise, and the search ends.
  const whole = await plan({ ...series, status: 'done', occurrenceStatuses: { '2027-01-10': 'pending' } });
  expect([whole.waits, whole.days('alarm'), (await plan({ ...series, status: 'done' })).days('alarm')]).toEqual(['finished', ['2027-01-10'], []]);
  // A single one that ended days ago still snoozes, until it is finished.
  const ended = { ...series, frequency: 'none' as const, startDay: '2027-01-07', endDay: '2027-01-07' };
  vi.setSystemTime(at('2027-01-12'));
  expect([(await plan(ended)).waits, (await plan({ ...ended, status: 'done' })).waits]).toEqual(['aula', 'finished']);
  mocks.held.mockReturnValue([]);
});

it('manda ao Android a identidade do despertador desligado que toca mais uma vez hoje, e ela muda com ele', async () => {
  const off = { ...freshEntry('off', null, '2027-01-07', 'alarm'), startTime: '07:00', enabled: false };
  mocks.entries.mockResolvedValue([off, { ...off, id: 'outro' }]);
  mocks.reactivated.mockReturnValue(['off']);
  const { configureAlerts } = await import('../core/alarms/alarms');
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

it('o toque de Reativar hoje cai quando o compromisso fica só com a notificação', async () => {
  const at = DateTime.fromISO('2027-01-07T07:00', { zone: 'America/Sao_Paulo' }).toMillis();
  vi.useFakeTimers({ now: at + 3_600_000, toFake: ['Date'] });
  const entry = { ...freshEntry('aula', null, '2027-01-07'), startTime: '07:30', endTime: '08:30', alarmOffset: 30, alarmEnabled: false, mode: 'alarm' as const };
  mocks.reactivated.mockReturnValue(['aula']);
  mocks.held.mockReturnValue([{ source: 'aula', at: at + 7_200_000, original: at, postponedFrom: at, again: true }]);
  const { configureAlerts } = await import('../core/alarms/alarms');
  const verdict = async (value: unknown) => {
    mocks.entries.mockResolvedValue([value]);
    await configureAlerts();
    return [Object.keys(JSON.parse(mocks.replacePlan.mock.lastCall![1])), Object.values(JSON.parse(mocks.replacePlan.mock.lastCall![5])).map(Boolean)];
  };
  expect(await verdict(entry)).toEqual([['aula'], [true]]);
  // The notification has the same identity in Android: the ring has to be refused by name.
  expect(await verdict({ ...entry, mode: 'notification' as const })).toEqual([['aula'], [false]]);
  mocks.reactivated.mockReturnValue([]);
  mocks.held.mockReturnValue([]);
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
  const { configureAlerts } = await import('../core/alarms/alarms');
  const { takeQuickAlarmsSaved } = await import('../core/alarms/plan');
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
  const { alarmSource, newEventAlarm } = await import('../core/model');
  const { loadAlarm } = await import('../core/alarms/alarms');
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

it('tira da barra só a notificação de evento excluído, concluído, finalizado ou movido; renomear ou mexer em outro dia da série não tira', async () => {
  const at = (day: number, hour: number) => DateTime.fromObject({ year: 2027, month: 1, day, hour }, { zone: 'America/Sao_Paulo' });
  vi.useFakeTimers({ now: +at(7, 6), toFake: ['Date'] });
  const event = (id: string, hour: string) => ({ ...freshEntry(id, null, '2027-01-08'), zone: 'America/Sao_Paulo', startTime: `${hour}:00`, endTime: `${hour}:30` });
  const daily = { ...event('serie', '09'), startDay: '2027-01-01', endDay: '2027-01-01', frequency: 'daily' as const, completed: ['2027-01-07'],
    occurrenceStatuses: { '2027-01-09': 'done' as const, '2027-01-10': 'inProgress' as const } };
  const saved = new Map([{ ...event('renomeado', '09'), title: 'Outro nome' }, event('movido', '11'), { ...event('finalizado', '09'), status: 'done' as const }, daily]
    .map(entry => [entry.id, entry]));
  const aniversario = { ...freshEntry('aniversario', null, '2027-01-12'), zone: 'America/Sao_Paulo', allDay: true };
  saved.set('aniversario', aniversario);
  const notice = (source: string, start: DateTime, tag = source) => ({ tag, source, start: +start });
  mocks.notices.mockResolvedValue([notice('renomeado', at(8, 9)), notice('movido', at(8, 9)), notice('excluido', at(8, 9)),
    notice('serie', at(7, 9), 'concluido'), notice('serie', at(8, 9), 'amanha'), notice('aniversario', at(12, 0)),
    notice('finalizado', at(8, 9)), notice('serie', at(9, 9), 'dia finalizado'), notice('serie', at(10, 9), 'em andamento')]);
  mocks.context.mockImplementation(async (id: string) => ({ entry: saved.get(id) }));
  mocks.quick.mockReturnValue([]);
  mocks.entries.mockResolvedValue([]);
  const { configureAlerts } = await import('../core/alarms/alarms');
  await configureAlerts();
  expect(mocks.removeNotices.mock.calls).toEqual([[['movido', 'excluido', 'concluido', 'finalizado', 'dia finalizado']]]);
  // The ones that stay go to Android with the name and the end of now.
  const updated = () => JSON.parse(mocks.updateNotices.mock.lastCall![0]);
  expect(updated().map(({ tag }: { tag: string }) => tag)).toEqual(['renomeado', 'amanha', 'aniversario', 'em andamento']);
  expect(updated()[0]).toMatchObject({ source: 'renomeado', title: 'Outro nome', reminder: { start: +at(8, 9), end: +at(8, 9) + 1_800_000 } });
  // Changed only on its day, the occurrence takes the notification of the series.
  const start = +at(8, 9);
  saved.set('serie', { ...daily, recurrenceRange: { excluded: [start] } } as typeof daily);
  mocks.entries.mockResolvedValue([{ ...event('a-parte', '09'), title: 'Só hoje', icalParentId: 'serie', recurrenceId: start }]);
  mocks.notices.mockResolvedValue([notice('serie', at(8, 9), 'amanha')]);
  await configureAlerts();
  expect(updated()).toMatchObject([{ tag: 'amanha', source: 'a-parte', title: 'Só hoje' }]);
  expect(mocks.removeNotices).toHaveBeenCalledTimes(1);
});

it('avisa do dia inteiro pelo relógio do aparelho, mesmo numa agenda de outro fuso, e só tira o aviso da barra quando o dia muda', async () => {
  const [zone, previous] = ['America/Sao_Paulo', Settings.defaultZone];
  Settings.defaultZone = zone;
  try {
    const at = (text: string) => +DateTime.fromISO(`2027-01-${text}`, { zone });
    vi.useFakeTimers({ now: at('10T08:00'), toFake: ['Date'] });
    const holiday = { ...freshEntry('feriado', null, '2027-01-12'), zone: 'UTC', allDay: true, mode: 'alarm' as const, notifyWithAlarm: true, offsets: [1440],
      notificationTime: '09:00', alarmTime: '22:00', alarmOffset: 0, alarmNoticeOffset: null };
    mocks.entries.mockResolvedValue([holiday]);
    mocks.context.mockResolvedValue({ entry: holiday });
    mocks.held.mockReturnValue([{ source: 'feriado', at: at('12T22:10'), original: at('12T22:00') }]);
    // O segundo foi planejado antes de uma viagem, à meia-noite de outro fuso; o último é do dia em que o evento estava antes.
    mocks.notices.mockResolvedValue([['certo', at('12T00:00')], ['viagem', Date.UTC(2027, 0, 12)], ['movido', at('11T00:00')]].map(([tag, start]) => ({ tag, source: 'feriado', start })));
    const { configureAlerts } = await import('../core/alarms/alarms');
    const plan = async () => { await configureAlerts(); return mocks.replacePlan.mock.lastCall!.map(value => typeof value === 'string' ? JSON.parse(value) : value); };
    const [jobs, , , , , held] = await plan();
    expect(jobs.map((job: { mode: string; at: number }) => [job.mode, job.at])).toEqual([['notification', at('11T09:00')], ['alarm', at('12T22:00')]]);
    expect(jobs[0].reminder).toMatchObject({ start: at('12T00:00'), allDay: { first: '2027-01-12', last: '2027-01-12' } });
    expect(Object.values(held)).toMatchObject([{ source: 'feriado' }]);
    expect(mocks.removeNotices.mock.calls).toEqual([[['movido']]]);
    // Pausado naquele dia, também pelo relógio do aparelho.
    mocks.entries.mockResolvedValue([{ ...holiday, alarmPause: { startDay: '2027-01-12', endDay: '2027-01-12' } }]);
    const [paused, , pauses] = await plan();
    expect(paused.map((job: { mode: string }) => job.mode)).toEqual(['notification']);
    expect(pauses).toEqual({ feriado: { startAt: at('12T00:00'), endBefore: at('13T00:00') } });
  } finally {
    Settings.defaultZone = previous;
    mocks.held.mockReturnValue([]);
  }
});

it('salvar o despertador devolve o toque dispensado, menos o horário próprio de um que só foi deslocado', async () => {
  const [now, hour] = [Date.now(), 3_600_000];
  const snoozed = { source: 'acordar', at: now + 600_000, original: now - 300_000 };
  const moved = { source: 'acordar', at: now + 26 * hour, original: now + 24 * hour, postponedFrom: now + 24 * hour };
  const { restoreSavedAlarm } = await import('../core/alarms/alarms');
  const restores = async (...held: unknown[]) => {
    mocks.held.mockReturnValue(held); mocks.restore.mockClear();
    await restoreSavedAlarm('acordar');
    return mocks.restore.mock.calls.length;
  };
  // Em soneca hoje e com o de amanhã deslocado: devolver o original de amanhã faria tocar duas vezes.
  expect([await restores(snoozed), await restores(snoozed, moved), await restores(moved), await restores({ ...moved, source: 'outro' })]).toEqual([1, 0, 0, 1]);
  mocks.held.mockReturnValue([]);
});

it('pede um plano novo quando muda no despertador padrão o que os botões dos avisos e a soneca em grupo usam', async () => {
  const { samePlannedAlarm } = await import('../core/alarms/plan');
  const { alarm } = builtInDefaults;
  const changes: Partial<typeof alarm>[] = [{ sound: 'silent' }, { sound: 'custom', alarmTone: { uri: 'content://toque', title: 'Sino' } }, { vibrate: false }, { snooze: 5 },
    { ringMinutes: 2 }, { rampSeconds: 0 }];
  expect(changes.filter(change => samePlannedAlarm(alarm, { ...alarm, ...change }))).toEqual([]);
  expect(samePlannedAlarm(alarm, { ...alarm, alarmNoticeOffset: 60 })).toBe(true);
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
  const { configureAlerts } = await import('../core/alarms/alarms');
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

it('diz ao Android de que agenda é cada despertador, para o Não perturbe poder ser só de algumas', async () => {
  const zone = 'America/Sao_Paulo';
  vi.useFakeTimers({ now: +DateTime.fromISO('2027-01-07T06:00', { zone }), toFake: ['Date'] });
  const day = '2027-01-08';
  mocks.calendars = [{ id: 'trabalho', name: 'Trabalho', color: '#fff', mode: 'silent', visible: true }];
  mocks.entries.mockResolvedValue([{ ...freshEntry('avulso', null, day, 'alarm'), zone }, { ...freshEntry('reuniao', 'trabalho', day), zone, mode: 'alarm' }, { ...freshEntry('solto', null, day), zone, mode: 'alarm' }]);
  mocks.quick.mockReturnValue([]);
  const { configureAlerts } = await import('../core/alarms/alarms');
  await configureAlerts();
  const jobs = JSON.parse(mocks.replacePlan.mock.lastCall![0]) as { source: string; mode: string; agenda?: string }[];
  expect(Object.fromEntries(jobs.filter(job => job.mode === 'alarm').map(job => [job.source, job.agenda]))).toEqual({ avulso: undefined, reuniao: 'trabalho', solto: 'unassigned' });
});
