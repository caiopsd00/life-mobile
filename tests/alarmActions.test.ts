import { DateTime } from 'luxon';
import { beforeEach, expect, it, vi } from 'vitest';
import { type Entry, alarmSource, eventAlarms, freshEntry, newEventAlarm } from '../src/model';

const mocks = vi.hoisted(() => ({ entries: new Map<string, Entry>(), calls: [] as string[] }));
vi.mock('../src/alarms/alarms', () => ({ alarms: {
  dismissAlarm: async (source: string, at: number) => { mocks.calls.push(`dispensa ${source} ${at}`); },
  undoDismissal: async (source: string, at: number) => { mocks.calls.push(`desfaz ${source} ${at}`); },
  moveAlarm: async (source: string, at: number, to: number) => { mocks.calls.push(`desloca ${source} ${at} ${to}`); return source !== 'preso'; },
  cancelSnooze: async (source: string) => { mocks.calls.push(`volta ${source}`); return true; },
}, ringAgainToday: async ({ source }: { source: string }, at: number) => { mocks.calls.push(`reativa ${source} ${at}`); return true; } }));
vi.mock('../src/storage', () => ({
  saveEntry: async (entry: Entry) => { mocks.entries.set(entry.id, entry); },
  loadEntryContext: async (id: string) => ({ entry: mocks.entries.get(id) }),
}));

import { alarmActions, type AlarmNotice } from '../src/alarms/alarmActions';
import { alarmCards } from '../src/alarms/alarmList';

const now = DateTime.local().set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
const day = now.toFormat('yyyy-MM-dd');
const once: Entry = { ...freshEntry('once', null, day, 'alarm'), startTime: '11:00', endTime: '11:00', alarmTime: '11:00' };
// From 23:00 on, a fresh commitment for today starts tomorrow.
const meeting: Entry = { ...freshEntry('meeting', 'work', day), startDay: day, endDay: day, startTime: '12:00', endTime: '13:00', mode: 'alarm',
  alarms: [{ ...newEventAlarm('first'), alarmOffset: 0 }, { ...newEventAlarm('second'), alarmOffset: 30 }] };
let notice: AlarmNotice | undefined;
const actions = alarmActions({ write: async job => { await job(); }, rearm: () => undefined, notify: next => { notice = next; }, queueChanged: () => undefined });
const cards = (snoozedUntil?: number) => alarmCards([...mocks.entries.values()], now,
  snoozedUntil ? new Map([['once', { source: 'once', at: snoozedUntil, original: +now.plus({ hours: 1 }) }]]) : undefined);

beforeEach(() => { mocks.entries = new Map([[once.id, once], [meeting.id, meeting]]); mocks.calls = []; notice = undefined; });

it('desfaz o toque dispensado sem perder o que mudou no compromisso depois', async () => {
  const chosen = cards();
  expect(chosen).toHaveLength(3);
  await actions.dismiss(chosen, 1);
  expect(notice!.text).toBe('3 despertadores dispensados · 1 já estava desligado');
  expect(mocks.entries.get('once')!.enabled).toBe(false);
  expect(mocks.entries.get('meeting')!.alarms!.map(alarm => alarm.alarmSkipDay)).toEqual([day, day]);
  mocks.entries.set('meeting', { ...mocks.entries.get('meeting')!, title: 'Novo título' });
  await notice!.undo!();
  expect(mocks.entries.get('once')).toEqual(once);
  expect(mocks.entries.get('meeting')).toMatchObject({ title: 'Novo título', alarms: meeting.alarms });
  expect(mocks.calls.filter(call => call.startsWith('desfaz'))).toHaveLength(3);
  await actions.dismiss([{ ...chosen[0], nextAt: +now.plus({ days: 1 }) }]);
  expect(notice!.text).toBe('Toque das 10:00 de amanhã dispensado');
});

it('desativa e devolve também a soneca que esperava; sem pedir, não mostra aviso', async () => {
  const until = +now.plus({ minutes: 20 });
  const card = cards(until).find(item => item.source === 'once')!;
  await actions.setActive([card], false, 'none');
  expect(notice).toBeUndefined();
  await actions.setActive([card], false, 'undo');
  expect(notice!.text).toBe('Despertador das 11:00 desativado');
  mocks.calls = [];
  await notice!.undo!();
  expect(mocks.entries.get('once')!.enabled).toBe(true);
  expect(mocks.calls).toEqual([`desfaz ${alarmSource(once, card.alarm)} ${until}`]);
  // Uma soneca encerrada não muda a agenda: só o Android a devolve.
  await actions.stopSnooze(card);
  expect(notice!.text).toBe('Soneca desativada');
  mocks.calls = [];
  await notice!.undo!();
  expect(mocks.calls).toEqual([`desfaz ${alarmSource(once, card.alarm)} ${until}`]);
});

it('desloca para antes ou depois sem confirmar e desfaz: o toque volta ao próprio horário, e a soneca, ao que ela tinha', async () => {
  const at = Date.now() + 600_000;
  const to = at - 300_000;
  const move = (source: string, waiting: boolean, time = at) => ({ source, at: time, to, waiting });
  await actions.move([move('toque', false)]);
  expect(notice!.text).toContain(`Deslocado para ${DateTime.fromMillis(to).toFormat('HH:mm')}`);
  await actions.move([move('toque', false), move('soneca', true), move('preso', true)]);
  expect(notice!.text).toMatch(/^2 despertadores deslocados para .* · 1 não pôde mudar$/);
  mocks.calls = [];
  await notice!.undo!();
  // Só esses toques voltam: outra soneca do mesmo despertador fica.
  expect(mocks.calls).toEqual([`desloca toque ${to} ${at}`, `desloca soneca ${to} ${at}`]);
  // Com o horário anterior já passado, o toque fica no novo em vez de se perder.
  await actions.move([move('toque', false, Date.now() - 1)]);
  mocks.calls = [];
  await expect(notice!.undo!()).rejects.toThrow();
  expect(mocks.calls).toEqual([]);
  notice = undefined;
  await expect(actions.move([move('preso', true)])).rejects.toThrow();
  expect(notice).toBeUndefined();
});

it('reativa hoje só o despertador que já passou, sem mexer na agenda, e desfaz', async () => {
  const start = DateTime.local().startOf('day');
  const card = (id: string, startDay: string) => {
    const entry: Entry = { ...once, id, startDay, endDay: startDay, startTime: '00:00', enabled: false };
    return { entry, alarm: eventAlarms(entry)[0] };
  };
  const at = Date.now() + 600_000;
  await actions.ringAgain([card('passou', start.toFormat('yyyy-MM-dd')), card('ontem', start.minus({ days: 1 }).toFormat('yyyy-MM-dd'))], at);
  expect(mocks.calls).toEqual([`reativa passou ${at}`]);
  expect(notice!.text).toMatch(/^1 despertador reativado para .* · 1 não pôde mudar$/);
  expect([...mocks.entries.values()]).toEqual([once, meeting]);
  await notice!.undo!();
  expect(mocks.calls.at(-1)).toBe('volta passou');
});

it('volta ao horário normal só o toque deslocado escolhido', async () => {
  const at = Date.now() + 3_600_000;
  const own = at - 1_800_000;
  mocks.calls = [];
  await actions.undoMove('toque', at, own);
  expect(mocks.calls).toEqual([`desloca toque ${at} ${own}`]);
  await expect(actions.undoMove('preso', at, own)).rejects.toThrow();
});

it('dispensa juntos dois toques do mesmo despertador, cada um no seu dia, e desfaz os dois', async () => {
  const daily: Entry = { ...freshEntry('diario', null, day, 'alarm'), startTime: '11:00', endTime: '11:00', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] };
  mocks.entries = new Map([[daily.id, daily]]);
  const [card] = alarmCards([daily], now);
  const tomorrow = now.plus({ days: 1 }).toFormat('yyyy-MM-dd');
  const later = { ...card, key: `diario@2`, nextAt: card.nextAt! + 86_400_000, nextDay: tomorrow };
  await actions.dismiss([card, later]);
  expect(mocks.entries.get('diario')!.skipDay).toBe(`${day} ${tomorrow}`);
  await notice!.undo!();
  expect(mocks.entries.get('diario')!.skipDay ?? '').toBe('');
});

it('ao desativar, dispensa todos os toques que esperavam do despertador, também os deslocados, e desfaz todos', async () => {
  const first = +now.plus({ minutes: 20 });
  const moved = +now.plus({ days: 1, hours: 2 });
  const card = cards(first).find(item => item.source === 'once')!;
  await actions.setActive([card], false, 'undo', [{ source: 'once', at: first }, { source: 'once', at: moved }, { source: 'outro', at: moved }]);
  expect(mocks.calls).toEqual([`dispensa once ${first}`, `dispensa once ${moved}`]);
  mocks.calls = [];
  await notice!.undo!();
  expect(mocks.calls).toEqual([`desfaz once ${first}`, `desfaz once ${moved}`]);
});
