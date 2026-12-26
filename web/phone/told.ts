import type { Snooze } from '../../core/alarms/alarmList';
import { ringAmong } from '../../core/alarms/plan';
import { alarmOfSource, type Calendar, type Entry, entryAlerts } from '../../core/model';
import type { AlarmOrder } from '../../core/protocol/alarmOrders';
import type { MirrorPhone } from '../../core/protocol/mirrorFormat';
import type { ViewState } from '../../core/protocol/viewFormat';
import { takeMovedSeries } from '../../core/shared/takenOver';

/** What is known here of the alarms, which only ring on the phone. */
export const phone: {
  /** What the phone last told besides its database: the choices it keeps apart and the alarms Android holds. Nothing until it tells. */
  now?: MirrorPhone;
  /** What was asked of the alarms since then, in order. */
  orders: AlarmOrder[];
  /** The commitments with an alarm, as the page last read them, and the agendas they are in. */
  entries: Entry[]; calendars: Calendar[];
} = { orders: [], entries: [], calendars: [] };

export function hearPhone({ device, orders = [] }: Pick<ViewState, 'device' | 'orders'>) {
  phone.now = device;
  phone.orders = orders;
}
/** One just asked for already counts, before the server is read again. */
export function noteOrder(order: AlarmOrder) {
  phone.orders = [...phone.orders, order];
  // As on the phone, where the plan that takes those series to Android is what forgets them.
  if (order.name === 'plan') takeMovedSeries();
}

/** The alarm a ring that waits is of now; nothing once the agenda does not have it. */
export const nameOf = ({ source, original, again, zone }: Snooze) => ringAmong(phone.entries.filter(entry =>
  entryAlerts(entry, phone.calendars.find(({ id }) => id === entry.calendarId)).alarm), source, original, again, zone)?.ring.source;

/** The commitments of every ring the phone told of: which of them still wait is only known with these at hand. */
export const ringingEntries = (device = phone.now) =>
  [...new Set([...device?.alarms.heldRings ?? [], ...device?.alarms.dismissals ?? []].map(({ source }) => alarmOfSource(source).entryId))];
