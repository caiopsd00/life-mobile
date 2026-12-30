import { farAlarms, silentAt } from '../../core/alarms/farAlarms';
import { priceListSource } from '../../core/alarms/panelAlarms';
import type { PhoneAlarms } from '../../core/alarms/phoneAlarms';
import { orderAlarm } from '../storage';
import { movePriceList, panelAlarms } from './priceList';
import { nameOf, noteOrder, phone } from './told';

const ofPhone = farAlarms({ told: () => phone.now?.alarms, waiting: () => phone.orders, nameOf, silent: (source, at) => silentAt(phone.entries, source, at), order: async (name, args) => noteOrder(await orderAlarm(name, args)) });

/** The alarms of the phone, for the page: how they are there, and what is done to them goes as an order. Its sounds only play there. */
export const alarms = {
  ...ofPhone,
  panelAlarms,
  moveAlarm: (source, at, to) => source === priceListSource ? movePriceList(at, to) : ofPhone.moveAlarm(source, at, to),
  listAlarmSounds: async () => [], playAlarmSound: async () => undefined, stopAlarmSound: async () => undefined,
} satisfies Partial<PhoneAlarms>;
