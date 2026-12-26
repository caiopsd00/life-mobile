import type { Calendar } from '../core/model';
import type { AlarmOrder, AlarmOrderName } from '../core/protocol/alarmOrders';

/** The agendas as the page may use them: into one the phone still keeps nothing goes from here. */
export const usable = (calendars: Calendar[]) => calendars.some(({ keptByPhone }) => keptByPhone)
  ? calendars.map(calendar => calendar.keptByPhone ? { ...calendar, googleWritable: false, googleMeetSupported: false, googlePrimaryWritable: false } : calendar) : calendars;

const texts: Partial<Record<AlarmOrderName, string>> = {
  moveAlarm: 'O celular não deslocou o despertador: ele já tinha tocado, ou mudou por lá.',
  ringAgain: 'O celular não reativou o despertador: o horário já tinha passado, ou ele mudou por lá.',
};
const ringOf = ({ name, args }: AlarmOrder) => name === 'ringAgain' ? (JSON.parse(args[0]) as { source: string }).source : args[0];
/** What to say of these orders, once the phone answered them, when it could not do one. Asked for something else right after, only the last of it counts. */
export function notDone(over: number[], all: AlarmOrder[]) {
  const failed = all.find((order, index) => over.includes(order.id) && order.done === false && texts[order.name]
    && !all.slice(index + 1).some(later => ringOf(later) === ringOf(order)));
  return failed && texts[failed.name];
}
