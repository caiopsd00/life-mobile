import { DateTime } from 'luxon';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Quiet } from '../core/alarms/phoneAlarms';
import { type Entry, type EventAlarm, alarmSource, eventAlarms, freshEntry, keepUntouched, newEventAlarm } from '../core/model';

type Ring = { source: string; at: number; original: number };
// In Android: the rings that wait, in snooze, moved or in the queue, what rings now and what was dismissed in a notification. The other rings are further ahead than what it has.
const mocks = vi.hoisted(() => ({ entries: new Map<string, Entry>(), calls: [] as string[], waits: [] as Ring[], ringing: [] as Ring[], dispensed: [] as Ring[], quiet: null as Quiet | null }));
vi.mock('../core/alarms/alarms', () => ({ restoreSavedAlarm: async (source: string) => { mocks.dispensed = mocks.dispensed.filter(ring => ring.source !== source); }, configureAlerts: async () => { mocks.calls.push('plano'); }, ringAgainToday: async ({ source }: { source: string }, at: number) => { mocks.calls.push(`reativa ${source} ${at}`); return true; } }));
vi.mock('../core/storage', () => ({
  changeEntries: async (ids: string[], change: (entry: Entry) => Entry | undefined) => [...new Set(ids)].flatMap(id => {
    const before = mocks.entries.get(id);
    if (!before) return [];
    const after = change(before);
    if (after) mocks.entries.set(id, after);
    else mocks.entries.delete(id);
    return [{ before, after }];
  }),
  loadSeries: async (id: string) => [...mocks.entries.values()].filter(entry => entry.id === id || entry.icalParentId === id),
  undoEntries: async (edits: { before: Entry; after?: Entry }[]) => {
    for (const { before, after } of edits) mocks.entries.set(before.id, after ? keepUntouched(mocks.entries.get(before.id)!, after, before) : before);
  },
}));

import { alarmActions, type AlarmNotice } from '../core/alarms/alarmActions';
import { editAlarm } from '../core/alarms/alarmEdits';
import { alarmCards } from '../core/alarms/alarmList';
import { recordEdits } from '../core/records/recordEdits';
import { runWith } from './support/device';

runWith({ alarms: {
  quiet: () => mocks.quiet && { ...mocks.quiet, kept: [] },
  heldRings: () => [...mocks.waits, ...mocks.ringing],
  dismissAlarm: async (source: string, at: number) => {
    mocks.calls.push(`dispensa ${source} ${at}`);
    return mocks.waits.some(ring => ring.source === source && ring.at === at);
  },
  undoDismissal: async (source: string, at: number) => { mocks.calls.push(`desfaz ${source} ${at}`); },
  dispensed: () => mocks.dispensed,
  dispenseAgain: async (source: string, at: number) => { mocks.calls.push(`redispensa ${source} ${at}`); return true; },
  moveAlarm: async (source: string, at: number, to: number) => { mocks.calls.push(`desloca ${source} ${at} ${to}`); return source !== 'preso'; },
  cancelSnooze: async (source: string) => { mocks.calls.push(`volta ${source}`); return true; },
} });

const now = DateTime.local().set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
const day = now.toFormat('yyyy-MM-dd');
const once: Entry = { ...freshEntry('once', null, day, 'alarm'), startTime: '11:00', endTime: '11:00', alarmTime: '11:00' };
// From 23:00 on, a fresh commitment for today starts tomorrow.
const meeting: Entry = { ...freshEntry('meeting', 'work', day), startDay: day, endDay: day, startTime: '12:00', endTime: '13:00', mode: 'alarm',
  alarms: [{ ...newEventAlarm('first'), alarmOffset: 0 }, { ...newEventAlarm('second'), alarmOffset: 30 }] };
let notice: AlarmNotice | undefined;
const actions = alarmActions({ write: async job => { await job(); }, calendars: [], notify: next => { notice = next; }, queueChanged: () => undefined });
const cards = (snoozedUntil?: number) => alarmCards([...mocks.entries.values()], now,
  snoozedUntil ? new Map([['once', { source: 'once', at: snoozedUntil, original: +now.plus({ hours: 1 }) }]]) : undefined);

beforeEach(() => { Object.assign(mocks, { entries: new Map([[once.id, once], [meeting.id, meeting]]), calls: [], waits: [], ringing: [], dispensed: [], quiet: null }); notice = undefined; });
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

it('desativa e devolve também a soneca que esperava', async () => {
  const until = +now.plus({ minutes: 20 });
  mocks.waits = [{ source: 'once', at: until, original: +now }];
  const card = cards(until).find(item => item.source === 'once')!;
  await actions.setActive([card], false);
  expect(notice!.text).toBe('Despertador das 11:00 desativado');
  mocks.calls = [];
  await notice!.undo!();
  expect(mocks.entries.get('once')!.enabled).toBe(true);
  expect(mocks.calls).toEqual(['plano', `desfaz ${alarmSource(once, card.alarm)} ${until}`]);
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
  expect(mocks.calls.splice(0)).toEqual([`desloca toque ${at} ${own}`]);
  await notice!.undo!();
  expect(mocks.calls).toEqual([`desloca toque ${own} ${at}`]);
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
  mocks.waits = [['once', first], ['once', moved], ['outro', moved]].map(([source, at]) => ({ source: source as string, at: at as number, original: +now }));
  const card = cards(first).find(item => item.source === 'once')!;
  const [out, back] = ['dispensa', 'desfaz'].map(call => [`${call} once ${first}`, `${call} once ${moved}`]);
  for (const act of [() => actions.setActive([card], false), () => actions.remove([card])]) {
    await act();
    expect(mocks.entries.get('once')?.enabled ?? false).toBe(false);
    await notice!.undo!();
    expect(mocks.entries.get('once')).toEqual(once);
    expect(mocks.calls.splice(0)).toEqual([...out, 'plano', ...back]);
  }
  // Sem conseguir mudar a agenda, eles continuam esperando.
  mocks.entries.delete('once');
  for (const act of [() => actions.setActive([card], false), () => actions.remove([card])]) {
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
  const undo = await actions.editingRings([{ before: daily, after: { ...daily, startTime: '12:00', endTime: '12:00', alarmTime: '12:00' } }], edit);
  expect(mocks.calls.splice(0)).toEqual([`dispensa once ${snooze}`, 'muda']);
  await undo();
  expect(mocks.calls.splice(0)).toEqual(['plano', `desloca once ${tomorrow} ${moved}`, `desfaz once ${snooze}`]);
  await (await actions.editingRings([{ before: daily, after: { ...daily, title: 'Outro nome' } }], edit))();
  expect(mocks.calls.splice(0)).toEqual(['muda']);
  await expect(actions.editingRings([{ before: daily, after: { ...daily, startTime: '12:00' } }], async () => { throw new Error('Sem espaço.'); })).rejects.toThrow('Sem espaço.');
  expect(mocks.calls).toEqual([`dispensa once ${snooze}`, `desfaz once ${snooze}`]);
  // Finalizado cala também o que está tocando, e o Desfazer o devolve.
  const first = { ...meeting, startDay: DateTime.fromMillis(today).toFormat('yyyy-MM-dd'), endDay: DateTime.fromMillis(today).toFormat('yyyy-MM-dd'), startTime: DateTime.fromMillis(today).toFormat('HH:mm') };
  const source = alarmSource(first, first.alarms![0]);
  Object.assign(mocks, { waits: [], ringing: [{ source, at: today, original: today }], calls: [] });
  await (await actions.editingRings([{ before: first, after: { ...first, status: 'done' } }], edit))();
  expect(mocks.calls).toEqual([`dispensa ${source} ${today}`, 'muda', 'plano', `desfaz ${source} ${today}`]);
});

it('muda o registro como ele está agora, e não a cópia que a lista ainda mostra', async () => {
  const shown = cards();
  const [second, first] = shown.filter(card => card.entry.id === 'meeting');
  const alarmsNow = () => mocks.entries.get('meeting')!.alarms!;
  // Os dois de uma vez, e depois um por um, antes de a lista recarregar.
  await actions.setActive(shown, false);
  expect(alarmsNow().map(alarm => alarm.alarmEnabled)).toEqual([false, false]);
  await actions.setActive([first], true);
  await actions.setActive([second], true);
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
  mocks.ringing = [{ source: 'once', at: card.nextAt!, original: card.nextAt! }];
  await actions.dismiss([card]);
  expect(notice).toEqual({ text: 'Já está tocando' });
  await actions.dismiss(shown, 1);
  expect(notice!.text).toBe('2 despertadores dispensados · 1 já está tocando · 1 já estava desligado');
  expect(mocks.entries.get('once')).toEqual(once);
  await actions.stopSnooze({ ...card, snoozedUntil: card.nextAt });
  expect(notice).toEqual({ text: 'Já está tocando' });
});

it('ligar e editar um ou vários têm Desfazer, que devolve o interruptor, a pausa, o toque dispensado e a soneca de cada um', async () => {
  vi.useFakeTimers({ now: +now, toFake: ['Date'] });
  const pause = { startDay: day };
  const paused: Entry = { ...once, id: 'pausado', alarmPause: pause };
  const off: Entry = { ...once, id: 'desligado', enabled: false };
  mocks.entries = new Map([once, paused, off, meeting].map(entry => [entry.id, entry]));
  const before = new Map(mocks.entries);
  const all = cards();
  const at = all.find(card => card.source === 'once')!.nextAt!;
  const snooze = +now.plus({ minutes: 20 });
  // Dispensado pela notificação: só o Android sabe.
  const dismissed = { source: 'once', at, original: at };
  mocks.dispensed = [dismissed];
  const quieter = (entry: Entry, alarm: EventAlarm) => editAlarm(entry, alarm, { snooze: 3 }, now);
  await actions.edit(all, quieter);
  expect(notice!.text).toBe('5 despertadores alterados · 2 foram ligados');
  expect(cards().every(card => card.active && card.alarm.snooze === 3)).toBe(true);
  expect(mocks.dispensed).toEqual([]);
  await notice!.undo!();
  expect(mocks.entries).toEqual(before);
  expect(mocks.calls).toEqual(['plano', `redispensa once ${at}`]);

  await actions.edit(all.filter(card => card.source === 'desligado'), quieter);
  expect(notice!.text).toBe('Despertador alterado e ligado');
  await actions.edit(all.filter(card => card.source === 'once'), quieter);
  expect(notice!.text).toBe('Despertador alterado');
  await notice!.undo!();

  mocks.dispensed = [dismissed];
  mocks.calls = [];
  await actions.setActive(all.filter(card => ['once', 'desligado', 'pausado'].includes(card.source)), true);
  expect(notice!.text).toBe('3 despertadores ativados');
  await notice!.undo!();
  expect(mocks.entries.get('pausado')).toEqual(paused);
  expect(mocks.calls).toEqual(['plano', `redispensa once ${at}`]);

  // A pausa nova cala a soneca que tocaria nela: o Desfazer a devolve.
  mocks.waits = [{ source: 'once', at: snooze, original: +now.minus({ minutes: 5 }) }];
  mocks.entries.set('once', { ...once, startTime: '09:55', frequency: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], startDay: now.minus({ days: 1 }).toFormat('yyyy-MM-dd') });
  mocks.calls = [];
  const [card] = cards().filter(item => item.source === 'once');
  await actions.edit([card], (entry, alarm) => editAlarm(entry, alarm, { alarmPause: pause }, now));
  await notice!.undo!();
  expect(mocks.calls).toEqual([`dispensa once ${snooze}`, 'plano', `desfaz once ${snooze}`]);
});

it('mudar um avulso em soneca não o leva para amanhã, e o que já tocou liga no próximo dia', async () => {
  vi.useFakeTimers({ now: +now, toFake: ['Date'] });
  const rang = (id: string): Entry => ({ ...once, id, startTime: '09:55', endTime: '09:55', alarmTime: '09:55' });
  mocks.entries = new Map(['soneca', 'tocou'].map(id => [id, rang(id)]));
  const cardOf = (id: string) => ({ entry: rang(id), alarm: eventAlarms(rang(id))[0] });
  mocks.waits = [{ source: 'soneca', at: +now.plus({ minutes: 5 }), original: +now.minus({ minutes: 5 }) }];
  await actions.edit([cardOf('soneca'), cardOf('tocou')], (entry, alarm) => editAlarm(entry, alarm, { snooze: 3 }, now));
  expect([...mocks.entries.values()].map(entry => [entry.snooze, entry.startDay])).toEqual([[3, day], [3, now.plus({ days: 1 }).toFormat('yyyy-MM-dd')]]);
  expect(notice!.text).toBe('2 despertadores alterados · 1 foi ligado');
  expect(mocks.calls).toEqual([]);
  // Pausar sem data de fim não é ligar.
  const off = { ...once, enabled: false };
  mocks.entries = new Map([[off.id, off]]);
  await actions.edit([{ entry: off, alarm: eventAlarms(off)[0] }], (entry, alarm) => editAlarm(entry, alarm, { alarmPause: {} }, now));
  expect(mocks.entries.get(off.id)).toMatchObject({ enabled: true, alarmPause: {} });
  expect(notice!.text).toBe('Despertador alterado');
});

it('ligar, desligar, editar e excluir pelo quadradinho valem para a série toda, com os dias alterados à parte, e desfazem dia por dia', async () => {
  const days = { frequency: 'daily' as const };
  const [first, second] = meeting.alarms!;
  const series: Entry = { ...meeting, ...days, id: 'serie' };
  const inDays = (count: number) => now.plus({ days: count }).toFormat('yyyy-MM-dd');
  const apart = (id: string, count: number, alarms: EventAlarm[]): Entry => ({ ...meeting, id, startDay: inDays(count), endDay: inDays(count), icalParentId: 'serie', alarms });
  // Amanhã o despertador ganhou outra antecedência; depois de amanhã, está desligado; o último só tem o de meia hora, com outra identidade.
  const own = [apart('amanha', 1, [{ ...first, alarmOffset: 45 }, second]), apart('depois', 2, [{ ...first, alarmEnabled: false, alarmSkipDay: inDays(2) }, second]),
    apart('outro', 3, [{ ...second, id: 'novo' }]), apart('passou', -9, [first, second])];
  mocks.entries = new Map([series, ...own, meeting].map(entry => [entry.id, entry]));
  const before = new Map(mocks.entries);
  const alarmsOf = (read: (alarm: EventAlarm) => unknown) => ['serie', 'amanha', 'depois', 'outro', 'passou', 'meeting'].map(id => mocks.entries.get(id)!.alarms!.map(read));
  const card = cards().find(item => item.source === 'serie:alarm:first')!;
  mocks.waits = [{ source: 'amanha:alarm:first', at: +now.plus({ days: 1 }), original: +now.plus({ days: 1, hours: 1, minutes: 15 }) }];

  await actions.setActive([card], false);
  expect(notice!.text).toBe('Despertador das 12:00 desativado');
  expect(alarmsOf(alarm => alarm.alarmEnabled !== false)).toEqual([[false, true], [false, true], [false, true], [true], [true, true], [true, true]]);
  expect(mocks.calls).toEqual([`dispensa amanha:alarm:first ${mocks.waits[0].at}`]);
  await notice!.undo!();
  expect(mocks.entries).toEqual(before);

  // O mesmo despertador escolhido em dois dias conta uma vez.
  const other = cards().find(item => item.source === 'amanha:alarm:first')!;
  await actions.edit([card, other], (entry, alarm) => editAlarm(entry, alarm, { snooze: 3 }, now));
  expect(notice!.text).toBe('Despertador alterado');
  expect(alarmsOf(alarm => [alarm.alarmOffset, alarm.snooze, alarm.alarmEnabled !== false].join())).toEqual([['0,3,true', '30,10,true'], ['45,3,true', '30,10,true'],
    ['0,3,true', '30,10,true'], ['30,10,true'], ['0,10,true', '30,10,true'], ['0,10,true', '30,10,true']]);
  await notice!.undo!();
  expect(mocks.entries).toEqual(before);

  await actions.remove([{ entry: series, alarm: second }]);
  expect(notice!.text).toBe('Despertador excluído');
  expect(alarmsOf(alarm => alarm.id)).toEqual([['first'], ['first'], ['first'], [], ['first', 'second'], ['first', 'second']]);
  await notice!.undo!();
  expect(mocks.entries).toEqual(before);
});

it('devolve com Desfazer o toque adiantado que já venceu e está guardado, mesmo com o horário normal ainda por vir', async () => {
  const past = +now.minus({ minutes: 10 });
  mocks.waits = [{ source: 'once', at: past, original: +now.plus({ hours: 1 }) }];
  mocks.dispensed = [{ source: 'once', at: +now.plus({ hours: 1 }), original: +now.plus({ hours: 1 }) }];
  vi.useFakeTimers({ now: +now, toFake: ['Date'] });
  await actions.edit(cards().filter(card => card.source === 'once'), entry => ({ ...entry, startTime: '12:00', endTime: '12:00', alarmTime: '12:00' }));
  expect(mocks.calls).toEqual([`dispensa once ${past}`]);
  await notice!.undo!();
  expect(mocks.calls.slice(1)).toEqual(['plano', `redispensa once ${+now.plus({ hours: 1 })}`, `desfaz once ${past}`]);
  expect(mocks.entries.get('once')).toEqual(once);
});

it('diz que o novo horário cai no Não perturbe ao deslocar, reativar, voltar, ligar e alterar, e quantos quando são só alguns', async () => {
  const [noon, night] = [+now.plus({ hours: 2 }), +now.set({ hour: 23 })];
  mocks.quiet = { standalone: true, agendas: false, except: [], domo: ['lista'], until: +now.set({ hour: 18 }) };
  const silent = ' · em Não perturbe até 18:00';
  const said = async (action: Promise<unknown>) => { await action; return notice!.text; };
  const move = (sources: string[], to = noon) => said(actions.move(sources.map(source => ({ source, at: +now.plus({ hours: 1 }), to, waiting: false }))));
  const second = alarmSource(meeting, meeting.alarms![1]);
  expect(await move(['once'])).toBe(`Deslocado para 12:00${silent}`);
  expect([await move(['once'], night), await move(['meeting'])]).toEqual(['Deslocado para 23:00', 'Deslocado para 12:00']);
  expect(await move(['once', second, 'quick:x', 'preso'])).toBe('3 despertadores deslocados para 12:00 · 2 em Não perturbe até 18:00 · 1 não pôde mudar');
  expect(await move(['domo:lista'])).toBe(`Deslocado para 12:00${silent}`);
  expect(await said(actions.undoMove('once', night, noon))).toBe(`Voltou para 12:00${silent}`);
  const early = { ...once, startTime: '09:00', endTime: '09:00', alarmTime: '09:00' };
  vi.useFakeTimers({ now: +now, toFake: ['Date'] });
  expect(await said(actions.ringAgain([{ entry: early, alarm: eventAlarms(early)[0] }], noon))).toBe(`Reativado para 12:00${silent}`);
  mocks.entries.set('once', { ...once, enabled: false });
  expect(await said(actions.edit(cards().filter(card => card.source === 'once'), entry => ({ ...entry, enabled: true, vibrate: false })))).toBe(`Despertador alterado e ligado${silent}`);
  expect(await said(actions.setActive(cards(), true))).toBe('3 despertadores ativados · 1 em Não perturbe até 18:00');
  expect(await said(actions.setActive(cards(), false))).toBe('3 despertadores desativados');
  const editor = recordEdits({ write: job => job() as Promise<void>, records: { save: async () => undefined } as never, alarmActions: actions, notify: next => { notice = next; }, leaving: change => change() });
  expect(await said(editor.save(once, once, false))).toBe(`Alarme salvo${silent}`);
  expect(await said(editor.save(once, { ...once, enabled: false }, true))).toBe(`Despertador alterado e ligado${silent}`);
  expect(await said(editor.save({ ...once, enabled: false }, once, true))).toBe('Despertador alterado');
});

it('dispensa o guardado pelo Não perturbe sem tirar o toque de amanhã, e desativar ou excluir o leva junto, com Desfazer', async () => {
  const past = +now.minus({ hours: 1 });
  const daily: Entry = { ...once, id: 'diario', startTime: '09:00', endTime: '09:00', alarmTime: '09:00', frequency: 'daily' };
  mocks.entries.set('diario', daily);
  mocks.waits = [{ source: 'diario', at: past, original: past }];
  const [card] = alarmCards([daily], now, undefined, undefined, new Map([['diario', { at: past, original: past }]]));
  expect(card.nextAt).toBe(+now.plus({ hours: 23 }));
  await actions.dismiss([card]);
  expect(notice!.text).toBe('Toque das 09:00 dispensado');
  expect(mocks.calls).toEqual([`dispensa diario ${past}`]);
  expect(mocks.entries.get('diario')).toEqual(daily);
  await notice!.undo!();
  expect(mocks.calls.at(-1)).toBe(`desfaz diario ${past}`);
  for (const change of [() => actions.setActive([card], false), () => actions.remove([card])]) {
    mocks.calls = [];
    await change();
    expect(mocks.calls).toContain(`dispensa diario ${past}`);
    expect(mocks.entries.get('diario')?.enabled ?? false).toBe(false);
    await notice!.undo!();
    expect(mocks.calls).toContain(`desfaz diario ${past}`);
    expect(mocks.entries.get('diario')).toEqual(daily);
  }
});
