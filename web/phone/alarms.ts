import { farAlarms, silentAt } from '../../core/alarms/farAlarms';
import type { PhoneAlarms } from '../../core/alarms/phoneAlarms';
import { orderAlarm } from '../storage';
import { nameOf, noteOrder, phone } from './told';

/** The alarms of the phone, for the page: how they are there, and what is done to them goes as an order. Its sounds only play there. */
export const alarms = {
  ...farAlarms({ told: () => phone.now?.alarms, waiting: () => phone.orders, nameOf, silent: (source, at) => silentAt(phone.entries, source, at), order: async (name, args) => noteOrder(await orderAlarm(name, args)) }),
  listAlarmSounds: async () => [], playAlarmSound: async () => undefined, stopAlarmSound: async () => undefined,
} satisfies Partial<PhoneAlarms>;
