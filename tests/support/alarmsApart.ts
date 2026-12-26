import { DateTime } from 'luxon';
import { expect } from 'vitest';
import type { AlarmNotice } from '../../core/alarms/alarmActions';
import type { AlarmOrder } from '../../core/protocol/alarmOrders';
import type { Entry } from '../../core/model';
import { fakeAndroid } from './fakeAndroid';
import type { Side, TwoSides } from './twoSides';

/** What a screen does with the alarms of a side, wherever they are. */
export function alarmScreen(side: Side, saved?: () => Promise<unknown>) {
  let notice: AlarmNotice | undefined;
  let entries: Entry[] = [];
  const read = async () => entries = await side.storage.loadAlarmEntries(await side.storage.loadOverview());
  const write = async (job: () => Promise<unknown>) => { await job(); await saved?.(); await read(); await side.alarms.configureAlerts(); };
  const actions = side.alarmActions.alarmActions({ write, calendars: [], notify: next => { notice = next; }, queueChanged: () => undefined });
  const native = () => side.device.alarms!;
  return {
    actions, write, read, entries: () => entries,
    /** Whether the agenda, as it is now, has this ring. */
    has: ({ source, at }: { source: string; at: number }) => !!side.alarmPlan.ringAmong(entries, source, at),
    notice: () => notice,
    async cards() {
      await read();
      return side.alarmList.alarmCards(entries, DateTime.local(), side.alarmList.snoozesBySource(native().snoozes()),
        new Set(native().dispensed().map(({ source, at }) => side.alarmList.alarmDispatchKey(source, at))));
    },
    async undo() { const undo = notice?.undo; notice = undefined; await undo?.().catch(() => undefined); },
  };
}

/** What Android holds apart from the plan, for one to be compared with another; a ring kept from its time only counts while the agenda has it. */
export function holds(native: Pick<NonNullable<Side['device']['alarms']>, 'heldRings' | 'dispensed' | 'dismissals' | 'reactivated'>, { has }: Pick<ReturnType<typeof alarmScreen>, 'has'>) {
  const lines = (items: object[]) => [...new Set(items.map(item => JSON.stringify(item, Object.keys(item).sort())))].sort();
  // Only the phone knows where it was when a ring got its time.
  return { held: lines(native.heldRings().map(({ zone: _zone, ...ring }) => ring)), dispensed: lines(native.dispensed().filter(has)), reactivated: [...native.reactivated()].sort(),
    dismissals: lines(native.dismissals().map(({ dismissedAt: _at, ...item }) => item)) };
}

/**
 * That two of them hold the same. A ring set, moved or taken out of the agenda on the computer and turned off there before the phone
 * knew of it is not in the phone's list of what was turned off: nothing of it waited there any more.
 */
export function expectSameAlarms(told: ReturnType<typeof holds>, real: ReturnType<typeof holds>, story: string) {
  const unknown = real.dismissals.filter(line => !told.dismissals.includes(line)).map(line => JSON.parse(line) as { how: string });
  expect(unknown.filter(({ how }) => how !== 'upcoming'), story).toEqual([]);
  expect({ ...told, dismissals: told.dismissals.filter(line => !real.dismissals.includes(line)) }, story).toEqual({ ...real, dismissals: [] });
}

/** The computer and the phone it asks: the Life is kept by the server, and Android is only on the phone. */
export function computerOf(sides: TwoSides) {
  const android = fakeAndroid();
  let told = holdsNow();
  let waiting: AlarmOrder[] = [];
  function holdsNow() {
    const { snoozes, heldRings, dispensed, dismissals, reactivated } = android.native;
    return { snoozes: snoozes(), heldRings: heldRings(), dispensed: dispensed(), dismissals: dismissals(), reactivated: reactivated() };
  }
  sides.phone.device.alarms = android.native;
  sides.server.device.alarms = sides.server.far.farAlarms({
    told: () => told, waiting: () => waiting,
    nameOf: ring => sides.server.alarmPlan.ringAmong(screen.entries(), ring.source, ring.original, ring.again, ring.zone)?.ring.source,
    silent: (source, at) => sides.server.far.silentAt(screen.entries(), source, at),
    order: async (name, args) => { waiting.push(await sides.server.storage.orderAlarm(name, args)); },
  }) as unknown as typeof android.native;
  // What went along with a change is only known by asking the server again.
  const screen = alarmScreen(sides.server, async () => { waiting = await sides.server.storage.loadAlarmOrders(true); });
  return {
    android, screen,
    /** The phone gets what is waiting, does it and tells how its alarms are. */
    async deliver() {
      await sides.talk();
      await sides.phone.alarms.configureAlerts();
      told = holdsNow();
      // The phone may tell how its alarms are before it tells what it carried out: nothing is shown as done twice.
      const [replayed, real] = [sides.server.device.alarms!, android.native].map(native => ({ ...holds(native, screen), dismissals: [] }));
      expect(replayed, `de novo: ${JSON.stringify(waiting)}`).toEqual(real);
      await sides.talk();
      waiting = await sides.server.storage.loadAlarmOrders(true);
    },
    /** The phone only tells how its alarms are, as after a ring. */
    tell() { told = holdsNow(); },
  };
}
