import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { type Entry, alarmSource, eventAlarms, freshEntry, newEventAlarm } from '../src/model';

type Ring = { source: string; at: number; original?: number };
// In Android: the snoozes and moved rings that wait, and what rings now. The other rings are further ahead than what it has.
const mocks = vi.hoisted(() => ({ entries: new Map<string, Entry>(), calls: [] as string[], waits: [] as Ring[], ringing: [] as Ring[] }));
vi.mock('../src/alarms/alarms', () => ({ alarms: {
  snoozes: () => mocks.waits, heldRings: () => [...mocks.waits, ...mocks.ringing],
  dismissAlarm: async (source: string, at: number) => {
    mocks.calls.push(`dispensa ${source} ${at}`);
    return mocks.waits.some(ring => ring.source === source && ring.at === at);
  },
  undoDismissal: async (source: string, at: number) => { mocks.calls.push(`desfaz ${source} ${at}`); },
  restoreDispensed: async () => undefined,
  moveAlarm: async (source: string, at: number, to: number) => { mocks.calls.push(`desloca ${source} ${at} ${to}`); return source !== 'preso'; },
  cancelSnooze: async (source: string) => { mocks.calls.push(`volta ${source}`); return true; },
}, configureAlerts: async () => { mocks.calls.push('plano'); }, ringAgainToday: async ({ source }: { source: string }, at: number) => { mocks.calls.push(`reativa ${source} ${at}`); return true; } }));
vi.mock('../src/storage', () => ({
  changeEntry: async (id: string, change: (entry: Entry) => Entry) => {
    const entry = mocks.entries.get(id);
    if (entry) mocks.entries.set(id, change(entry));
    return entry;
  },
  removeAlarmCard: async (id: string) => {
    const entry = mocks.entries.get(id);
    if (!mocks.entries.delete(id)) throw new Error('O despertador já foi removido.');
    return { entry };
  },
  restoreAlarmCard: async ({ entry }: { entry: Entry }) => { mocks.entries.set(entry.id, entry); },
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

beforeEach(() => { Object.assign(mocks, { entries: new Map([[once.id, once], [meeting.id, meeting]]), calls: [], waits: [], ringing: [] }); notice = undefined; });
afterEach(() => { vi.useRealTimers(); });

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
  mocks.waits = [{ source: 'once', at: until }];
  const card = cards(until).find(item => item.source === 'once')!;
  await actions.setActive([card], false, 'undo');
  expect(notice!.text).toBe('Despertador das 11:00 desativado');
  mocks.calls = [];
  await notice!.undo!();
  expect(mocks.entries.get('once')!.enabled).toBe(true);
  expect(mocks.calls).toEqual([`desfaz ${alarmSource(once, card.alarm)} ${until}`]);
  // Também não deixa na tela o Desfazer da mudança anterior, que religaria o despertador.
  await actions.dismiss([card]);
  expect(notice!.undo).toBeDefined();
  await actions.setActive([card], false, 'none');
  expect(notice).toBeUndefined();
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

it('ao desativar ou excluir, dispensa todos os toques que esperavam do despertador, também os deslocados, e desfaz todos', async () => {
  const [first, moved] = [+now.plus({ minutes: 20 }), +now.plus({ days: 1, hours: 2 })];
  mocks.waits = [{ source: 'once', at: first }, { source: 'once', at: moved }, { source: 'outro', at: moved }];
  const card = cards(first).find(item => item.source === 'once')!;
  const [out, back] = ['dispensa', 'desfaz'].map(call => [`${call} once ${first}`, `${call} once ${moved}`]);
  for (const act of [() => actions.setActive([card], false, 'undo'), () => actions.remove([card])]) {
    await act();
    expect(mocks.entries.get('once')?.enabled ?? false).toBe(false);
    await notice!.undo!();
    expect(mocks.entries.get('once')).toEqual(once);
    expect(mocks.calls.splice(0)).toEqual([...out, ...back]);
  }
  // Sem conseguir mudar a agenda, eles continuam esperando.
  mocks.entries.delete('once');
  for (const act of [() => actions.setActive([card], false, 'undo'), () => actions.remove([card])]) {
    await expect(act()).rejects.toThrow();
    expect(mocks.calls.splice(0)).toEqual([...out, ...back]);
  }
});

it('mudar o horário e desfazer devolve a soneca e o toque deslocado que a mudança tirou, e não mexe nos que ficam', async () => {
  const daily: Entry = { ...once, frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7] };
  const own = DateTime.fromISO(`${day}T11:00`, { zone: once.zone });
  // Hoje já tocou e está em soneca; o de amanhã foi deslocado.
  vi.useFakeTimers({ now: +own.plus({ minutes: 1 }), toFake: ['Date'] });
  const [today, tomorrow] = [+own, +own.plus({ days: 1 })];
  const [snooze, moved] = [today + 660_000, tomorrow + 3_600_000];
  mocks.waits = [{ source: 'once', at: snooze, original: today }, { source: 'once', at: moved, original: tomorrow }, { source: 'outro', at: snooze, original: today }];
  const edit = async () => { mocks.calls.push('muda'); };
  const undo = await actions.editingRings(daily, { ...daily, startTime: '12:00', endTime: '12:00', alarmTime: '12:00' }, undefined, edit);
  expect(mocks.calls.splice(0)).toEqual([`dispensa once ${snooze}`, 'muda']);
  await undo();
  expect(mocks.calls.splice(0)).toEqual(['plano', `desloca once ${tomorrow} ${moved}`, `desfaz once ${snooze}`]);
  await (await actions.editingRings(daily, { ...daily, title: 'Outro nome' }, undefined, edit))();
  expect(mocks.calls.splice(0)).toEqual(['muda']);
  await expect(actions.editingRings(daily, { ...daily, startTime: '12:00' }, undefined, async () => { throw new Error('Sem espaço.'); })).rejects.toThrow('Sem espaço.');
  expect(mocks.calls).toEqual([`dispensa once ${snooze}`, `desfaz once ${snooze}`]);
});

it('muda o registro como ele está agora, e não a cópia que a lista ainda mostra', async () => {
  const shown = cards();
  const [second, first] = shown.filter(card => card.entry.id === 'meeting');
  const alarmsNow = () => mocks.entries.get('meeting')!.alarms!;
  // Os dois de uma vez, e depois um por um, antes de a lista recarregar.
  await actions.setActive(shown, false, 'none');
  expect(alarmsNow().map(alarm => alarm.alarmEnabled)).toEqual([false, false]);
  await actions.setActive([first], true, 'none');
  await actions.setActive([second], true, 'none');
  expect(alarmsNow().map(alarm => alarm.alarmEnabled)).toEqual([true, true]);
  // O título e o horário mudaram no Google: só o dia dispensado muda aqui, e Desfazer não leva o que já estava dispensado.
  const moved = { title: 'Novo título', startTime: '15:00', endTime: '16:00' };
  mocks.entries.set('meeting', { ...meeting, ...moved });
  const tomorrow = now.plus({ days: 1 }).toFormat('yyyy-MM-dd');
  await actions.dismiss([first]);
  await actions.dismiss([{ ...first, nextAt: first.nextAt! + 86_400_000, nextDay: tomorrow }]);
  expect(alarmsNow()[0].alarmSkipDay).toBe(`${day} ${tomorrow}`);
  await notice!.undo!();
  expect(mocks.entries.get('meeting')).toEqual({ ...meeting, ...moved, alarms: [{ ...meeting.alarms![0], alarmSkipDay: day }, meeting.alarms![1]] });
  // Um excluído não volta a existir.
  mocks.entries.delete('once');
  await expect(actions.dismiss(shown.filter(card => card.source === 'once'))).rejects.toThrow('não existe mais');
  expect(mocks.entries.has('once')).toBe(false);
});

it('não diz que dispensou o que já está tocando, nem pula o dia dele, que ainda pode ir para a soneca', async () => {
  const shown = cards();
  const card = shown.find(item => item.source === 'once')!;
  mocks.ringing = [{ source: 'once', at: card.nextAt! }];
  await actions.dismiss([card]);
  expect(notice).toEqual({ text: 'Já está tocando' });
  await actions.dismiss(shown, 1);
  expect(notice!.text).toBe('2 despertadores dispensados · 1 já está tocando · 1 já estava desligado');
  expect(mocks.entries.get('once')).toEqual(once);
  await actions.stopSnooze({ ...card, snoozedUntil: card.nextAt });
  expect(notice).toEqual({ text: 'Já está tocando' });
});
