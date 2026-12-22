import { type Calendar, changeEntryAlert, type CreationDefaults, type Entry, newEventAlarm } from '../model';
import { newCommitment } from '../settings/creationDefaults';
import { searchKey } from '../shared/text';

/** What the panel's "Reservas para a agenda" gives: the reservations read in full, the blocks and what it could not read. */
export type PanelReservation = { code: string; checkIn: string; checkOut: string; name: string; phone: string; paidCents: number; payoutCents: number };
/** `note` is empty when the block has none, and null when the panel could not read it. */
export type PanelBlock = { uid: string; checkIn: string; checkOut: string; note: string | null };
export type PanelBookings = { reservations: PanelReservation[]; blocks: PanelBlock[]; problems: string[] };

/** The domo's check-in and check-out, the limits of each commitment. */
export const checkInTime = '14:00';
export const checkOutTime = '11:00';

/** 34596 → "R$ 345,96". */
export function brl(cents: number) {
  const [whole, part] = (Math.abs(cents) / 100).toFixed(2).split('.');
  return `${cents < 0 ? '-' : ''}R$ ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${part}`;
}

/**
 * One item for the agenda, as the panel's "Registrar não mapeadas" gives it. `before` is how the agenda has it now, so
 * the commitment is found even after Airbnb changed it. Only reservations have a guest.
 */
export type PanelChange = {
  action: 'new' | 'changed' | 'cancelled'; kind: 'reservation' | 'block'; key: string; checkIn: string; checkOut: string; title: string;
  before?: { checkIn: string; checkOut: string; title: string };
  guest?: { name: string; phone: string; paidCents: number; payoutCents: number };
  /** Of a cancelled reservation: all the money went back to the guest. Without it, some was kept or could not be read. */
  refunded?: boolean;
};
/** A decoration the guest paid for, as "Registrar não mapeadas" gives it: it goes on the day of the check-in. */
export type PanelDecoration = { key: string; code: string; title: string; day: string; price: number };
export type PanelRegistration = { agenda: PanelChange[]; decorations?: PanelDecoration[]; problems: string[] };

/** "Reservas para a agenda" brings everything, as if each item were new: what the agenda already has stays as it is. */
export const bookingsAsChanges = ({ reservations, blocks }: PanelBookings): PanelChange[] => [
  ...reservations.map(({ code, checkIn, checkOut, ...guest }) => ({ action: 'new' as const, kind: 'reservation' as const, key: code, checkIn, checkOut, title: `${guest.name} (Airbnb)`, guest })),
  ...blocks.map(({ uid, checkIn, checkOut, note }) => ({ action: 'new' as const, kind: 'block' as const, key: uid, checkIn, checkOut, title: note ? `${note} (Bloqueio)` : 'Bloqueio' })),
];

const codeLine = (code: string) => `Código Airbnb: ${code}`;
const reservationDescription = (code: string, guest: NonNullable<PanelChange['guest']>) =>
  [`Telefone: ${guest.phone}`, `O hóspede pagou: ${brl(guest.paidCents)}`, `Você recebe: ${brl(guest.payoutCents)}`, codeLine(code)].join('\n');
/** After a cancellation the money may change; whatever else the description has stays. */
const withMoney = (description: string, guest: NonNullable<PanelChange['guest']>) => description
  .replace(/^O hóspede pagou: .*$/m, `O hóspede pagou: ${brl(guest.paidCents)}`).replace(/^Você recebe: .*$/m, `Você recebe: ${brl(guest.payoutCents)}`);

const shortDay = (day: string) => day.split('-').reverse().slice(0, 2).join('/');
const stay = ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => `${shortDay(checkIn)} a ${shortDay(checkOut)}`;

export type Booking = { key: string; label: string; entry: Entry };
export type Adjustment = Booking & { original: Entry };
export type AgendaPlan = { create: Booking[]; update: Adjustment[]; remove: Booking[]; present: { key: string; label: string }[] };

const decorationLine = (code: string) => `Decoração do ${codeLine(code)}`;
/** The reservation a decoration's commitment is of; none for any other commitment. */
export const decorationCode = ({ description }: Pick<Entry, 'description'>) => /Decoração do Código Airbnb: (\w+)/.exec(description)?.[1];

/**
 * What the domo's agenda needs for these items, from 14:00 of the check-in to 11:00 of the check-out. A new reservation
 * is already there when a commitment has its code or takes the same days; a new block, when one takes the same days.
 * A changed or cancelled item is found by its code or by how the agenda has it, and takes the new days and title; one
 * that was never there is created, unless it was cancelled. New ones go to the Cronograma, in person, with the agenda's
 * own notifications. A cancelled one leaves the Cronograma and stays in the agenda, as money came in; only one refunded
 * in full leaves the agenda. Its decoration is another matter: it stays until the user deletes it.
 */
export function planChanges(changes: PanelChange[], calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: () => string): AgendaPlan {
  const mine = agenda.filter(entry => entry.calendarId === calendar.id && entry.kind === 'event' && entry.frequency === 'none');
  const onDays = ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => mine.filter(entry => entry.startDay === checkIn && entry.endDay === checkOut);
  const find = (change: PanelChange) => {
    // The decoration's description has the reservation's code too.
    if (change.kind === 'reservation') return mine.find(entry => entry.description.includes(codeLine(change.key)) && !decorationCode(entry)) ?? (change.action === 'new' ? onDays(change)[0] : undefined);
    const where = change.before ?? change;
    const blocks = change.action === 'new' ? onDays(where) : onDays(where).filter(entry => !entry.description.includes('Código Airbnb:'));
    return blocks.find(entry => entry.title === where.title) ?? blocks[0];
  };
  const plan: AgendaPlan = { create: [], update: [], remove: [], present: [] };
  for (const change of changes) {
    const { before } = change;
    const label = `${change.title} · ${stay(change)}${before && change.action === 'changed' && stay(before) !== stay(change) ? ` (antes ${stay(before)})` : ''}`;
    const found = find(change);
    const description = change.guest ? reservationDescription(change.key, change.guest) : 'Bloqueio do Airbnb';
    if (found && change.action === 'new') { plan.present.push({ key: change.key, label }); continue; }
    if (found && change.action === 'cancelled' && change.refunded) {
      const decorated = mine.some(entry => decorationCode(entry) === change.key);
      plan.remove.push({ key: change.key, label: `${label}${decorated ? '. A decoração continua na agenda.' : ''}`, entry: found });
      continue;
    }
    if (found) {
      const cancelled = change.action === 'cancelled';
      // It stays in the agenda, as a record, but no longer shows in the Cronograma.
      const entry = { ...found, title: change.title, startDay: change.checkIn, startTime: checkInTime, endDay: change.checkOut, endTime: checkOutTime,
        description: change.guest && cancelled ? withMoney(found.description, change.guest) : found.description, ...(cancelled ? { includeInTimeline: false } : {}) };
      const same = (['title', 'startDay', 'startTime', 'endDay', 'endTime', 'description', 'includeInTimeline'] as const).every(field => entry[field] === found[field]);
      if (same) plan.present.push({ key: change.key, label }); else plan.update.push({ key: change.key, label, entry, original: found });
      continue;
    }
    if (change.action === 'cancelled') { plan.present.push({ key: change.key, label: `${label} (não estava na agenda)` }); continue; }
    const entry = newCommitment(newId(), calendar, change.checkIn, defaults, { time: checkInTime, inTimeline: true });
    plan.create.push({ key: change.key, label, entry: { ...entry, title: change.title, description, endDay: change.checkOut, endTime: checkOutTime } });
  }
  plan.create.sort((a, b) => a.entry.startDay.localeCompare(b.entry.startDay));
  return plan;
}

const DAY = 24 * 60;
/** When the decoration's alarms ring, before 14:00 of the day: two days, one day and on the day; the natural petals, a week before too. */
export const decorationOffsets = (price: number) => [...price >= 250 ? [7 * DAY] : [], 2 * DAY, DAY, 0];

/**
 * Adds to the plan the paid decorations: from 14:00 to 14:30 of the check-in in the domo's agenda, with their alarms. One
 * already there by its code stays; with another price it takes the new title and alarms.
 */
export function planDecorations(plan: AgendaPlan, decorations: PanelDecoration[], calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: () => string): AgendaPlan {
  const next: AgendaPlan = { ...plan, create: [...plan.create], update: [...plan.update], present: [...plan.present] };
  for (const item of decorations) {
    const label = `${item.title} · ${shortDay(item.day)}, 14:00`;
    const description = [`Decoração de R$${item.price}`, decorationLine(item.code)].join('\n');
    const alarms = decorationOffsets(item.price).map(alarmOffset => newEventAlarm(newId(), { ...defaults.alarm, alarmTime: '14:00', alarmOffset }));
    const found = agenda.find(entry => entry.calendarId === calendar.id && entry.description.includes(decorationLine(item.code)));
    if (found?.title === item.title) { next.present.push({ key: item.key, label }); continue; }
    if (found) {
      next.update.push({ key: item.key, label, original: found, entry: { ...changeEntryAlert(found, calendar, 'alarm', true), title: item.title, description, alarms, alarmOffset: alarms[0]!.alarmOffset } });
      continue;
    }
    const entry = newCommitment(newId(), calendar, item.day, defaults, { time: '14:00', inTimeline: true });
    next.create.push({ key: item.key, label, entry: { ...changeEntryAlert(entry, calendar, 'alarm', true), title: item.title, description, endDay: item.day, endTime: '14:30', alarms, alarmOffset: alarms[0]!.alarmOffset } });
  }
  next.create.sort((a, b) => a.entry.startDay.localeCompare(b.entry.startDay));
  return next;
}

/** The Google agendas the Life may create events in. */
export const writableCalendars = (calendars: Calendar[]) => calendars.filter(calendar => calendar.googleSource && calendar.googleWritable);

/** The domo's agenda: the one chosen before or, until then, the only one with "domo" in the name. Never a guess among several. */
export function domoCalendar(calendars: Calendar[], saved: string) {
  const writable = writableCalendars(calendars);
  const named = writable.filter(calendar => searchKey(calendar.name).includes('domo'));
  return writable.find(calendar => calendar.id === saved) ?? (named.length === 1 ? named[0] : undefined);
}
