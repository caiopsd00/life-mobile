import type { AlarmSpot } from '../alarms/phoneAlarms';

/**
 * What the computer does to the alarms. The phone is the one that rings, so each step goes to it as an order, by the names Android
 * knows, and it carries them out one after another, with the agenda that comes along. The order only leaves the list once it is done.
 */
export type AlarmOrders = {
  /** `original`: when the alarm rang, of a snooze, which the phone can have joined to another one meanwhile. */
  dismissAlarm: [source: string, at: number, original?: number];
  /** `own`: the alarm's own time, of a ring that had been moved from it. */
  undoDismissal: [source: string, at: number, own?: number];
  /** `apart`: it had already been snoozed or moved, and was not at the alarm's own time. */
  moveAlarm: [source: string, at: number, to: number, apart?: boolean];
  ringAgain: [job: string, at: number];
  dispenseAgain: [source: string, at: number];
  /** `at`: when the snooze would ring. Past it, the alarm may be in another snooze, which the computer knows nothing of. */
  cancelSnooze: [source: string, at: number];
  restoreSaved: [source: string];
  /** At this point of the list Android gets the plan of alerts. `moved`: the series that changes since the one before it took to other days, which the server notes. */
  plan: string[];
  /** The same, with rings the change brought: one whose time passed on the way still rings, late. */
  expect: AlarmSpot[];
};
export type AlarmOrderName = keyof AlarmOrders;
/** How late Android itself still rings an alarm it did not have in time. */
export const latestRing = 30 * 60_000;
/** One still to be left, as when it goes along with a change of the agenda. */
export type AskedOrder = { [Name in AlarmOrderName]: { name: Name; args: AlarmOrders[Name] } }[AlarmOrderName];
/** `done`: how it went, once the phone tells. */
export type AlarmOrder = { [Name in AlarmOrderName]: { id: number; at: number; name: Name; args: AlarmOrders[Name]; done?: boolean } }[AlarmOrderName];
