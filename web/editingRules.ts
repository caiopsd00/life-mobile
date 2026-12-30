import { DateTime } from 'luxon';
import { domoCalendar } from '../core/airDomo/reservations';
import type { Calendar } from '../core/model';
import type { AlarmOrder, AlarmOrderName } from '../core/protocol/alarmOrders';

/** The agendas as the page may use them: into one the phone still keeps nothing goes from here. */
export const usable = (calendars: Calendar[]) => calendars.some(({ keptByPhone }) => keptByPhone)
  ? calendars.map(calendar => calendar.keptByPhone ? { ...calendar, googleWritable: false, googleMeetSupported: false, googlePrimaryWritable: false } : calendar) : calendars;

/**
 * The domo's agenda, once the server keeps it: until then what the panel found only goes there by the phone. `saved`: the one chosen on
 * the phone, which no other stands for.
 */
export function domoHere(calendars: Calendar[], saved = '') {
  const domo = domoCalendar(calendars, saved);
  const another = domo?.id !== saved && calendars.some(({ id }) => id === saved);
  return domo && !domo.keptByPhone && !another ? domo : undefined;
}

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

const minute = 60_000;
/** The phone asks for what is new every five minutes, and later than that with its screen off. */
const soon = 15 * minute;
/** What to say while the phone does not have the last changes of the alarms: until then it rings as it was. `next`: when one rings. */
export function waitingText(now: number, phoneAt: number | undefined, next?: number) {
  const silent = phoneAt !== undefined && now - phoneAt > soon;
  const at = phoneAt === undefined ? undefined : DateTime.fromMillis(phoneAt);
  const since = at?.toFormat(at.hasSame(DateTime.fromMillis(now), 'day') ? "'desde as' HH:mm" : "'desde' dd/MM 'às' HH:mm");
  return [silent ? `Há mudança nos despertadores que não chegou ao celular, sem contato ${since}. Até chegar, ele toca como estava.`
    : 'Mudança nos despertadores a caminho do celular.',
  next !== undefined && next - now <= soon && 'Falta pouco para um tocar. Confira no celular se ele já aparece.'].filter(Boolean).join(' ');
}
