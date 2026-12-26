import { writeFileSync } from 'node:fs';
import { DateTime, Settings } from 'luxon';
import { afterEach, it, vi } from 'vitest';
import { type Entry, freshEntry, newEventAlarm } from '../../core/model';
import { alarmScreen } from '../support/alarmsApart';
import { chance } from '../support/chance';
import { fakeAndroid } from '../support/fakeAndroid';
import { openSide } from '../support/twoSides';
const zone = 'America/Sao_Paulo'; const day = '2027-01-07';
const at = (time: string, date = day) => DateTime.fromISO(`${date}T${time}`, { zone }).toMillis();
const minute = 60_000; Settings.defaultZone = zone;
afterEach(() => { vi.useRealTimers(); });
const clock = (id: string, time: string, extra: Partial<Entry> = {}): Entry => ({ ...freshEntry(id, null, day, 'alarm'), title: id, zone, startDay: day, endDay: day, startTime: time, endTime: time, alarmTime: time, ...extra });
const event = (id: string, time: string, offsets: number[], extra: Partial<Entry> = {}): Entry => ({ ...freshEntry(id, null, day), title: id, zone, startDay: day, endDay: day, startTime: time,
  endTime: DateTime.fromISO(`${day}T${time}`).plus({ hours: 1 }).toFormat('HH:mm'), mode: 'alarm', alarms: offsets.map((alarmOffset, index) => ({ ...newEventAlarm(`a${index}`), alarmOffset })), ...extra });
const agenda = () => [clock('diario', '07:00', { frequency: 'daily', startDay: '2027-01-04', endDay: '2027-01-04' }), clock('cedo', '05:00', { frequency: 'daily', startDay: '2027-01-04', endDay: '2027-01-04' }),
  clock('unico', '09:00'), event('reuniao', '12:00', [0, 30]), event('aula', '10:00', [15], { frequency: 'daily' })];
/** Run by `run.sh`, which does the same on the Kotlin that rings: the stories of the other tests are only worth what this imitation is. */
it.runIf(process.env.TRACE)('grava as histórias da imitação do Android', async () => {
  vi.useFakeTimers({ now: at('06:00'), toFake: ['Date'] });
  const lines: string[] = [];
  const [from, to] = (process.env.SEEDS ?? '1-24').split('-').map(Number);
  for (let seed = from; seed <= to; seed++) {
    vi.setSystemTime(at('06:00'));
    const { next, among, under } = chance(seed);
    const own = await openSide();
    const android = fakeAndroid();
    const n = android.native;
    const state = () => ({ held: n.heldRings(), dispensed: n.dispensed(), dismissals: n.dismissals(), reactivated: n.reactivated() });
    const log = (op: string, args: unknown[], result: unknown) => lines.push(JSON.stringify({ seed, now: Date.now(), op, args, result: result ?? null, state: state() }));
    lines.push(JSON.stringify({ seed, now: Date.now(), op: 'new' }));
    own.device.alarms = new Proxy(n, { get: (target, name) => {
      const value = target[name as keyof typeof target] as (...args: never[]) => unknown;
      return ['replacePlan', 'moveAlarm', 'ringAgain', 'dismissAlarm', 'undoDismissal', 'cancelSnooze', 'restoreDispensed', 'dispenseAgain'].includes(String(name))
        ? async (...args: never[]) => { const result = await value(...args); log(String(name), args, name === 'replacePlan' ? null : result); return result; } : value;
    } });
    const screen = alarmScreen(own); const { actions } = screen;
    for (const entry of agenda()) await own.storage.saveEntry(entry);
    await own.alarms.configureAlerts();
    for (let step = 0; step < 30; step++) {
      vi.setSystemTime(Date.now() + 1000);
      const picked = next();
      const kind = among(['dismiss', 'dismiss', 'stop', 'move', 'move', 'back', 'again', 'turn', 'turn', 'edit', 'time', 'remove', 'undo', 'undo', 'undo', 'time passes', 'time passes'] as const);
      const amount = 1 + Math.floor(next() * 90); const together = under(0.4);
      if (kind === 'time passes') {
        const snooze = together ? 1 + Math.floor(amount / 10) : undefined;
        for (let passed = 0; passed < amount; passed += 5) { vi.setSystemTime(Date.now() + 5 * minute); android.ring(snooze); log('ring', [snooze ?? null], null); }
        await own.alarms.configureAlerts();
        continue;
      }
      const cards = await screen.cards(); const card = cards[Math.floor(picked * cards.length)];
      if (!card) continue;
      const ring = card.snoozedUntil ?? card.nextAt;
      const job = {
        dismiss: () => card.active && actions.dismiss([card]),
        stop: () => card.snoozedUntil !== undefined && card.postponedFrom === undefined && actions.stopSnooze(card),
        move: () => card.active && actions.move([{ source: card.source, at: ring!, to: Date.now() + amount * minute, waiting: card.snoozedUntil !== undefined }]),
        back: () => card.postponedFrom !== undefined && card.postponedFrom > Date.now() && actions.undoMove(card.source, card.snoozedUntil!, card.postponedFrom),
        again: () => card.snoozedUntil === undefined && actions.ringAgain([card], Date.now() + amount * minute),
        turn: () => actions.setActive([card], !card.active),
        edit: () => actions.edit([card], (entry, alarm) => entry.kind === 'alarm' ? { ...entry, vibrate: !entry.vibrate, enabled: true, skipDay: '' }
          : { ...entry, alarms: entry.alarms!.map(item => item.id === alarm.id ? { ...item, vibrate: !item.vibrate, alarmEnabled: true, alarmSkipDay: '' } : item) }),
        time: async () => {
          const before = card.entry; const startTime = DateTime.fromMillis(Date.now() + amount * minute).toFormat('HH:mm');
          const after = { ...before, startTime, ...(before.kind === 'alarm' ? { endTime: startTime, alarmTime: startTime } : { endTime: '23:59' }) };
          const back = await actions.editingRings([{ before, after }], wake => screen.write(async () => { await own.storage.saveEntry(after, before); await wake(); }));
          if (together) { await screen.write(() => own.storage.saveEntry(before, after)); await back(); }
        },
        remove: () => actions.remove([card]), undo: () => screen.undo(),
      }[kind];
      await Promise.resolve(job()).catch(() => undefined);
    }
  }
  writeFileSync(process.env.TRACE!, lines.join('\n'));
}, 100_000);
