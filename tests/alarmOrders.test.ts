import { DateTime, Settings } from 'luxon';
import { afterEach, expect, it, vi } from 'vitest';
import { type Entry, freshEntry, newEventAlarm } from '../core/model';
import { alarmScreen, computerOf, expectSameAlarms, holds } from './support/alarmsApart';
import { chance } from './support/chance';
import { fakeAndroid } from './support/fakeAndroid';
import { openSide, twoSides } from './support/twoSides';

const zone = 'America/Sao_Paulo';
const day = '2027-01-07';
const at = (time: string, date = day) => DateTime.fromISO(`${date}T${time}`, { zone }).toMillis();
const minute = 60_000;
Settings.defaultZone = zone;
afterEach(() => { vi.useRealTimers(); });

const clock = (id: string, time: string, extra: Partial<Entry> = {}): Entry =>
  ({ ...freshEntry(id, null, day, 'alarm'), title: id, zone, startDay: day, endDay: day, startTime: time, endTime: time, alarmTime: time, ...extra });
const event = (id: string, time: string, offsets: number[], extra: Partial<Entry> = {}): Entry => ({ ...freshEntry(id, null, day), title: id, zone, startDay: day, endDay: day, startTime: time,
  endTime: DateTime.fromISO(`${day}T${time}`).plus({ hours: 1 }).toFormat('HH:mm'), mode: 'alarm', alarms: offsets.map((alarmOffset, index) => ({ ...newEventAlarm(`a${index}`), alarmOffset })), ...extra });
const agenda = () => [clock('diario', '07:00', { frequency: 'daily', startDay: '2027-01-04', endDay: '2027-01-04' }), clock('cedo', '05:00', { frequency: 'daily', startDay: '2027-01-04', endDay: '2027-01-04' }),
  clock('unico', '09:00'), event('reuniao', '12:00', [0, 30]), event('aula', '10:00', [15], { frequency: 'daily' })];

/** The Life with these commitments kept by the server, and Android already with their plan. */
async function apart(entries = agenda()) {
  const sides = await twoSides();
  await sides.pass(['*']);
  const computer = computerOf(sides);
  for (const entry of entries) await sides.server.storage.saveEntry(entry);
  await computer.deliver();
  return { sides, ...computer };
}

it('o que é feito nos despertadores pelo computador deixa o celular como se fosse feito nele, também ao desfazer', async () => {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  for (const seed of process.env.SEMENTES?.split(',').map(Number) ?? [1, 2, 3, 115, 118, 132]) {
    vi.setSystemTime(at('06:00'));
    const { next, among, under } = chance(seed);
    const own = await openSide();
    const android = fakeAndroid();
    own.device.alarms = android.native;
    const here = alarmScreen(own);
    for (const entry of agenda()) await own.storage.saveEntry(entry);
    await own.alarms.configureAlerts();
    const there = await apart();
    const both = [here, there.screen];
    const trail: string[] = [];
    for (let step = 0; step < 24; step++) {
      vi.setSystemTime(Date.now() + 1000);
      const picked = next();
      const kind = among(['dismiss', 'dismiss', 'stop', 'move', 'move', 'back', 'again', 'turn', 'turn', 'edit', 'time', 'remove', 'undo', 'undo', 'undo', 'time passes', 'time passes'] as const);
      const amount = 1 + Math.floor(next() * 90);
      const together = under(0.4);
      trail.push(`${kind} ${picked.toFixed(2)} ${amount}${together ? ' entregue' : ''}`);
      if (kind === 'time passes') {
        await there.deliver();
        const snooze = together ? 1 + Math.floor(amount / 10) : undefined;
        for (let passed = 0; passed < amount; passed += 5) {
          vi.setSystemTime(Date.now() + 5 * minute);
          for (const one of [android, there.android]) one.ring(snooze);
        }
        // The phone tells what rang when the Life runs there again.
        await there.deliver();
        await own.alarms.configureAlerts();
      } else for (const screen of both) {
        const cards = await screen.cards();
        const card = cards[Math.floor(picked * cards.length)];
        if (!card) continue;
        const ring = card.snoozedUntil ?? card.nextAt;
        const { actions } = screen;
        const side = screen === here ? own : there.sides.server;
        const job = {
          dismiss: () => card.active && actions.dismiss([card]),
          stop: () => card.snoozedUntil !== undefined && card.postponedFrom === undefined && actions.stopSnooze(card),
          move: () => card.active && actions.move([{ source: card.source, at: ring!, to: Date.now() + amount * minute, waiting: card.snoozedUntil !== undefined }]),
          back: () => card.postponedFrom !== undefined && card.postponedFrom > Date.now() && actions.undoMove(card.source, card.snoozedUntil!, card.postponedFrom),
          again: () => card.snoozedUntil === undefined && actions.ringAgain([card], Date.now() + amount * minute),
          turn: () => actions.setActive([card], !card.active),
          edit: () => actions.edit([card], (entry, alarm) => entry.kind === 'alarm' ? { ...entry, vibrate: !entry.vibrate, enabled: true, skipDay: '' }
            : { ...entry, alarms: entry.alarms!.map(item => item.id === alarm.id ? { ...item, vibrate: !item.vibrate, alarmEnabled: true, alarmSkipDay: '' } : item) }),
          // As the editor saves another time.
          time: async () => {
            const before = card.entry;
            const startTime = DateTime.fromMillis(Date.now() + amount * minute).toFormat('HH:mm');
            const after = { ...before, startTime, ...(before.kind === 'alarm' ? { endTime: startTime, alarmTime: startTime } : { endTime: '23:59' }) };
            const bringRingsBack = await actions.editingRings([{ before, after }], (wake, along) => screen.write(async () => { await side.storage.saveEntry(after, before, along); await wake(); }), { whole: true });
            if (together) await bringRingsBack(along => screen.write(() => side.storage.saveEntry(before, after, along)));
          },
          remove: () => actions.remove([card]),
          undo: () => screen.undo(),
        }[kind];
        await Promise.resolve(job()).catch(() => undefined);
      }
      const story = `semente ${seed}: ${trail.join(' → ')}`;
      // Before it gets to the phone, the computer already shows how it will be.
      expectSameAlarms(holds(there.sides.server.device.alarms!, there.screen), holds(android.native, here), story);
      if (together) await there.deliver();
      const shown = async (screen: typeof here) => (await screen.cards()).map(({ entry: _entry, alarm: _alarm, ...card }) => card);
      expect(await shown(there.screen), story).toEqual(await shown(here));
    }
    await there.deliver();
    const story = `semente ${seed}: ${trail.join(' → ')}`;
    expectSameAlarms(holds(there.android.native, there.screen), holds(android.native, here), story);
    expect(there.android.ahead(Date.now() + 3 * 86_400_000), story).toEqual(android.ahead(Date.now() + 3 * 86_400_000));
    expect(there.android.rang, story).toEqual(android.rang);
    there.sides.expectSame();
    expect(await there.sides.server.storage.loadAlarmOrders(true)).toEqual([]);
  }
}, 240_000);

it('o toque marcado no computador que passou no caminho toca na hora em que o celular recebe, uma vez só', async () => {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  const { sides, android, screen, deliver } = await apart([clock('acordar', '07:00', { frequency: 'daily' }), event('visita', '08:00', [0])]);
  const { storage } = sides.server;
  const change = async (id: string, extra: Partial<Entry>) => {
    const before = (await storage.loadEntryContext(id)).entry!;
    await screen.write(() => storage.saveEntry({ ...before, ...extra }, before));
  };
  const heard = () => android.rang.splice(0).map(ring => [ring.source, DateTime.fromMillis(ring.at).toFormat('HH:mm'), DateTime.fromMillis(ring.own).toFormat('HH:mm')]);
  /** The clock goes on and what is due rings. */
  const until = (time: string) => { while (Date.now() < at(time)) { vi.setSystemTime(Date.now() + 10_000); android.ring(); } };
  // 7:00 became 6:30, and the phone only heard of it at 6:35.
  await change('acordar', { startTime: '06:30', endTime: '06:30', alarmTime: '06:30' });
  until('06:35');
  expect(heard()).toEqual([]);
  await deliver();
  until('07:30');
  expect(heard()).toEqual([['acordar', '06:35', '06:30']]);
  await deliver();
  // In time, it rings at its own time and not again.
  await change('visita', { startTime: '07:40', endTime: '08:40' });
  await deliver();
  until('07:42');
  await deliver();
  until('08:30');
  expect(heard()).toEqual([['visita:alarm:a0', '07:40', '07:40']]);
  // Turned off on the phone after the change, or too late to matter, it does not ring; and the computer is told of the one that was lost.
  await change('acordar', { startTime: '08:45', endTime: '08:45', alarmTime: '08:45' });
  until('09:20');
  await deliver();
  until('10:00');
  expect(heard()).toEqual([]);
  expect((await storage.loadAlarmOrders()).filter(order => order.done === false).map(order => order.args)).toEqual([[{ source: 'acordar', at: at('08:45') }]]);
  // The one in the plan rings meanwhile, and the user turns it off: the new time, a little before, does not call again.
  await change('acordar', { startTime: '10:20', endTime: '10:20', alarmTime: '10:20' });
  await deliver();
  await change('acordar', { startTime: '10:10', endTime: '10:10', alarmTime: '10:10' });
  until('10:25');
  await deliver();
  until('11:00');
  expect(heard()).toEqual([['acordar', '10:20', '10:20']]);
});

it('uma ordem que chega tarde ou não dá mais para fazer nunca segura o plano, e o computador fica sabendo', async () => {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  const { sides, android, screen, deliver } = await apart([clock('diario', '07:00', { frequency: 'daily' }), clock('outro', '08:00', { frequency: 'daily' })]);
  const { storage } = sides.server;
  const notDone = async () => (await storage.loadAlarmOrders()).filter(order => order.done === false).map(({ name, args }) => [name, ...args]);
  const card = async (id: string) => (await screen.cards()).find(item => item.source === id)!;
  // Moved to 6:20, it gets there at 6:25: it rings right away.
  await screen.actions.move([{ source: 'diario', at: at('07:00'), to: at('06:20'), waiting: false }]);
  vi.setSystemTime(at('06:25'));
  await deliver();
  vi.setSystemTime(at('06:26'));
  android.ring(10);
  expect(android.rang.splice(0)).toEqual([{ source: 'diario', at: at('06:26'), own: at('07:00') }]);
  await deliver();
  // Its snooze returns at 6:36. Turned off at 6:35 on the computer, by then it already rings again, and the snooze that follows is another one.
  vi.setSystemTime(at('06:35'));
  await screen.actions.stopSnooze(await card('diario'));
  vi.setSystemTime(at('06:37'));
  android.ring(10);
  await deliver();
  expect(await notDone()).toEqual([['dismissAlarm', 'diario', at('06:36'), at('07:00')]]);
  expect(android.native.snoozes()).toMatchObject([{ source: 'diario', at: at('06:47') }]);
  // One that was moved and turned off is in the phone's list, and comes back from there.
  await screen.actions.move([{ source: 'outro', at: at('08:00'), to: at('08:30'), waiting: false }]);
  await deliver();
  await screen.actions.dismiss([await card('outro')]);
  await deliver();
  expect(android.native.dismissals()).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'outro', at: at('08:30'), original: at('08:00'), how: 'upcoming' })]));
  await screen.undo();
  await deliver();
  expect(android.native.heldRings()).toEqual(expect.arrayContaining([expect.objectContaining({ source: 'outro', at: at('08:30'), postponedFrom: at('08:00') })]));
  await screen.actions.undoMove('outro', at('08:30'), at('08:00'));
  await deliver();
  // An order nobody understands, or that Android refuses with an error, only stays undone.
  await storage.orderAlarm('moveAlarm', ['outro', at('08:00'), at('09:00')]);
  await storage.orderAlarm('piscar' as 'plan', []);
  const { moveAlarm } = android.native;
  android.native.moveAlarm = async () => { throw new Error('sem espaço'); };
  await storage.saveEntry(clock('novo', '10:00'));
  await deliver();
  android.native.moveAlarm = moveAlarm;
  expect(android.ahead(at('10:01'))).toEqual(expect.arrayContaining([expect.stringContaining('novo'), expect.stringContaining('outro')]));
  expect((await notDone()).map(([name]) => name)).toEqual(['dismissAlarm', 'moveAlarm', 'piscar']);
  // Android without the plan: what depends on it waits, and is not lost.
  const { replacePlan } = android.native;
  android.native.replacePlan = async () => { throw new Error('sem permissão'); };
  await storage.saveEntry(clock('mais', '11:00'));
  await sides.talk();
  await expect(sides.phone.alarms.configureAlerts()).rejects.toThrow('sem permissão');
  expect((await sides.phone.storage.loadAlarmOrders(true)).map(({ name }) => name)).toEqual(['expect']);
  android.native.replacePlan = replacePlan;
  await deliver();
  expect(await storage.loadAlarmOrders(true)).toEqual([]);
  expect(android.ahead(at('11:01')).join()).toContain('mais');
});

it('o toque adiado segue a série dividida no computador, volta com o Desfazer e fica com o horário normal quando os dias mudam', async () => {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  const daily = { frequency: 'daily' as const, startDay: '2027-01-04', endDay: '2027-01-04' };
  const { sides, android, screen, deliver } = await apart([event('aula', '10:00', [15], daily), event('coral', '20:00', [15], daily)]);
  const { storage, recurring } = sides.server;
  const change = async (id: string, scope: 'following' | 'all', extra: Partial<Entry>) => {
    const series = (await storage.loadEntryContext(id)).entry!;
    const occurrence = recurring.recurringOccurrence(series, day)!;
    let made: Awaited<ReturnType<typeof storage.trackRecurringChange>> | undefined;
    await screen.write(async () => { made = await storage.trackRecurringChange({ series, original: series, occurrence, scope, newId: `${id}-nova`, edited: { ...recurring.occurrenceDraft(series, occurrence), ...extra } }); });
    return made!.changes;
  };
  /** The phone receives it and closes before Android has the plan. */
  const deliverClosing = async () => {
    await sides.talk();
    await sides.reopen('phone');
    sides.phone.device.alarms = android.native;
    await deliver();
  };
  const today = () => android.ahead(at('23:59')).map(line => line.replace(/ .*T(\d\d:\d\d).*? de .*T(\d\d:\d\d).*/, ' $1 de $2').replace(/ \S*T(\d\d:\d\d)\S*$/, ' $1'));
  await screen.actions.move([{ source: 'aula:alarm:a0', at: at('09:45'), to: at('09:55'), waiting: false }, { source: 'coral:alarm:a0', at: at('19:45'), to: at('19:55'), waiting: false }]);
  await deliver();
  const split = await change('aula', 'following', { title: 'Aula nova' });
  await change('coral', 'all', { startDay: '2027-01-08', endDay: '2027-01-08' });
  await deliverClosing();
  expect(today()).toEqual(['aula-nova:alarm:a0 12:55 de 12:45', 'coral:alarm:a0 22:45']);
  await screen.write(() => storage.undoChanges(split));
  await deliverClosing();
  expect(today()).toEqual(['aula:alarm:a0 12:55 de 12:45', 'coral:alarm:a0 22:45']);
  // Told once: the next plan no longer takes anything from one to the other.
  expect(await sides.phone.phone.readHanded()).toEqual([]);
});

const daily = { frequency: 'daily' as const, startDay: '2027-01-04', endDay: '2027-01-04' };
/** From 6:00, with this agenda; what is asked on the computer only gets to the phone when a test delivers it. */
async function morning(entries: Entry[]) {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  const made = await apart(entries);
  const { sides, android, screen } = made;
  const { storage, recurring } = sides.server;
  return {
    ...made, storage,
    until(time: string) { while (Date.now() < at(time)) { vi.setSystemTime(Date.now() + 10_000); android.ring(); } },
    /** What rang since the last time asked: when, and of which time. */
    heard: () => android.rang.splice(0).map(ring => `${DateTime.fromMillis(ring.at).toFormat('HH:mm')} (${DateTime.fromMillis(ring.own).toFormat('HH:mm')})`),
    card: async (id: string) => (await screen.cards()).find(item => item.source === id)!,
    move: (source: string, from: string, to: string) => screen.actions.move([{ source, at: at(from), to: at(to), waiting: false }]),
    edit: async (id: string) => screen.actions.edit([(await screen.cards()).find(item => item.source === id)!], entry => ({ ...entry, vibrate: !entry.vibrate })),
    async rename(id: string, scope: 'this' | 'following') {
      const series = (await storage.loadEntryContext(id)).entry!;
      const occurrence = recurring.recurringOccurrence(series, day)!;
      await screen.write(() => storage.trackRecurringChange({ series, original: series, occurrence, scope, newId: `${id}-nova`, edited: { ...recurring.occurrenceDraft(series, occurrence), title: 'Outro nome' } }));
    },
  };
}
type Morning = Awaited<ReturnType<typeof morning>>;

it.each<[string, (life: Morning) => Promise<unknown>, string, string[]]>([
  ['adiantado e desfeito', async life => { await life.move('acordar', '07:00', '06:20'); await life.screen.undo(); }, '06:25', ['07:00 (07:00)']],
  ['adiantado e depois adiado', async life => { await life.move('acordar', '07:00', '06:20'); await life.move('acordar', '06:20', '08:00'); }, '06:25', ['08:00 (07:00)']],
  ['o mesmo, tarde demais para o primeiro', async life => { await life.move('acordar', '07:00', '06:20'); await life.move('acordar', '06:20', '08:00'); }, '06:55', ['08:00 (07:00)']],
  ['adiantado e dispensado', async life => { await life.move('acordar', '07:00', '06:20'); await life.screen.actions.dismiss([await life.card('acordar')]); }, '06:25', []],
  ['adiantado, dispensado e desfeito', async life => { await life.move('acordar', '07:00', '06:20'); await life.screen.actions.dismiss([await life.card('acordar')]); await life.screen.undo(); }, '06:25', ['06:25 (07:00)']],
  ['reativado e desfeito', async life => { await life.screen.actions.ringAgain([await life.card('cedo')], at('06:20')); await life.screen.undo(); }, '06:25', ['07:00 (07:00)']],
])('o que foi feito em seguida no mesmo toque vale pelo último, mesmo se a hora do primeiro passou no caminho: %s', async (_name, ask, arrives, rings) => {
  const life = await morning([clock('acordar', '07:00', daily), clock('cedo', '05:00', daily)]);
  await ask(life);
  life.until(arrives);
  await life.deliver();
  life.until('08:30');
  expect(life.heard()).toEqual(rings);
});

it.each(['this', 'following'] as const)('o toque mudado hoje vale também se a série mudou depois, com tudo chegando junto: %s', async scope => {
  const life = await morning([event('aula', '10:00', [15], daily), event('coral', '10:30', [15], daily)]);
  await life.screen.write(() => life.storage.saveEntry(clock('outro', '22:00')));
  await life.move('aula:alarm:a0', '09:45', '09:00');
  await life.rename('aula', scope);
  await life.move('coral:alarm:a0', '10:15', '09:30');
  await life.screen.actions.dismiss([await life.card('coral:alarm:a0')]);
  await life.rename('coral', scope);
  await life.deliver();
  life.until('11:00');
  expect(life.heard()).toEqual(['09:00 (09:45)']);
});

it('o que a pessoa fez no celular depois da mudança do computador fica: o toque dispensado no aviso não volta, e o que já tocou não toca de novo', async () => {
  const life = await morning([clock('acordar', '07:00', daily), event('aula', '10:00', [15], daily)]);
  await life.edit('acordar');
  life.until('06:30');
  life.android.dismissNotice('acordar', at('07:00'));
  life.until('06:40');
  await life.deliver();
  life.until('07:30');
  expect(life.heard()).toEqual([]);
  // The day of a series gets a name of its own while its ring sounds.
  life.until('09:44');
  await life.rename('aula', 'this');
  vi.setSystemTime(at('09:46'));
  await life.deliver();
  expect(life.android.native.heldRings()).toMatchObject([{ at: at('09:45') }]);
  life.until('10:30');
  expect(life.heard()).toEqual(['09:46 (09:45)']);
  // Changed on the computer after it was turned off on the phone, it is on again.
  vi.setSystemTime(at('06:30', '2027-01-08'));
  await life.deliver();
  life.android.dismissNotice('acordar', at('07:00', '2027-01-08'));
  await life.deliver();
  await life.edit('acordar');
  await life.deliver();
  expect(life.android.ahead(at('07:01', '2027-01-08')).join()).toContain('acordar');
});

it('muitas mudanças viram poucos planos, e o que já foi feito não se repete se o Life fecha no meio', async () => {
  const many = Array.from({ length: 12 }, (_item, index) => clock(`d${index}`, '22:00', daily));
  const life = await morning([clock('cedo', '05:00', daily), event('aula', '10:00', [15], daily), ...many]);
  const { replacePlan } = life.android.native;
  let plans = 0;
  life.android.native.replacePlan = (...args) => { plans++; return replacePlan(...args); };
  for (const { id } of many) await life.edit(id);
  await life.deliver();
  expect(plans).toBe(1);

  await life.screen.actions.ringAgain([await life.card('cedo')], at('06:20'));
  await life.edit('d0');
  await life.screen.actions.ringAgain([await life.card('cedo')], at('06:40')).catch(() => undefined);
  life.until('06:15');
  await life.sides.talk();
  life.android.native.replacePlan = async () => { throw new Error('Life fechado'); };
  await expect(life.sides.phone.alarms.configureAlerts()).rejects.toThrow('Life fechado');
  life.android.native.replacePlan = replacePlan;
  await life.sides.reopen('phone');
  life.sides.phone.device.alarms = life.android.native;
  life.until('06:25');
  await life.deliver();
  life.until('07:30');
  expect(life.heard()).toEqual(['06:20 (05:00)']);
});

it('uma soneca juntada a outra é desativada, na pausa o computador diz que não dá, e um celular que ainda não tinha plano faz o que esperava', async () => {
  const life = await morning([clock('remedio', '07:00', daily), clock('reuniao', '07:05', daily), clock('noite', '23:30', { ...daily, alarmPause: { startDay: '2027-01-08', endDay: '2027-01-10' } })]);
  life.until('06:59');

  vi.setSystemTime(at('07:00'));
  life.android.ring(10);
  await life.deliver();
  vi.setSystemTime(at('07:05'));
  life.android.ring(10);
  await life.screen.actions.stopSnooze(await life.card('remedio'));
  await life.deliver();
  expect(life.android.native.snoozes()).toMatchObject([{ source: 'reuniao', at: at('07:15') }]);

  const toPause = [{ source: 'noite', at: at('23:30'), to: at('00:30', '2027-01-08'), waiting: false }];
  await expect(life.screen.actions.move(toPause)).rejects.toThrow('Nenhum despertador deslocado');

  // The phone begins with what the server had, and Android there was never told of any alarm.
  await life.move('noite', '23:30', '23:50');
  await life.sides.talk();
  const other = fakeAndroid();
  life.sides.phone.device.alarms = other.native;
  await life.sides.phone.alarms.configureAlerts();
  expect(other.native.heldRings()).toMatchObject([{ source: 'noite', at: at('23:50'), postponedFrom: at('23:30') }]);
});
