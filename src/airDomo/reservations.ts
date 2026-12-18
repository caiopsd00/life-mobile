import type { Calendar, CreationDefaults, Entry } from '../model';
import { newCommitment } from '../settings/creationDefaults';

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

const codeLine = (code: string) => `Código Airbnb: ${code}`;
const reservationDescription = (item: PanelReservation) =>
  [`Telefone: ${item.phone}`, `O hóspede pagou: ${brl(item.paidCents)}`, `Você recebe: ${brl(item.payoutCents)}`, codeLine(item.code)].join('\n');

export type Booking = { label: string; entry: Entry };
export type BookingPlan = { create: Booking[]; present: string[] };

/**
 * The commitments the owner's agenda still lacks. A reservation is already there when one of the agenda's commitments has
 * its code or takes the same days; a block, when one takes the same days. "(Airbnb)" sets them apart from the reservations
 * made elsewhere. They go to the Cronograma, in person, with the agenda's own notifications.
 */
export function planBookings(bookings: PanelBookings, calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: () => string): BookingPlan {
  const mine = agenda.filter(entry => entry.calendarId === calendar.id && entry.kind === 'event' && entry.frequency === 'none');
  const sameDays = (checkIn: string, checkOut: string) => mine.some(entry => entry.startDay === checkIn && entry.endDay === checkOut);
  const plan: BookingPlan = { create: [], present: [] };
  const add = (title: string, checkIn: string, checkOut: string, description: string, present: boolean) => {
    const label = `${title} · ${checkIn.split('-').reverse().slice(0, 2).join('/')} a ${checkOut.split('-').reverse().slice(0, 2).join('/')}`;
    if (present) { plan.present.push(label); return; }
    const entry = newCommitment(newId(), calendar, checkIn, defaults, { time: checkInTime, inTimeline: true });
    plan.create.push({ label, entry: { ...entry, title, description, endDay: checkOut, endTime: checkOutTime } });
  };
  for (const item of bookings.reservations) {
    add(`${item.name} (Airbnb)`, item.checkIn, item.checkOut, reservationDescription(item),
      mine.some(entry => entry.description.includes(codeLine(item.code))) || sameDays(item.checkIn, item.checkOut));
  }
  for (const item of bookings.blocks) add(`${item.note || 'Bloqueio'} (Airbnb)`, item.checkIn, item.checkOut, 'Bloqueio do Airbnb', sameDays(item.checkIn, item.checkOut));
  plan.create.sort((a, b) => a.entry.startDay.localeCompare(b.entry.startDay));
  return plan;
}

/** The owner's agenda: the one chosen before, or else the one called Dono. Only Google agendas the Life may write to. */
export function ownerCalendar(calendars: Calendar[], saved: string) {
  const writable = calendars.filter(calendar => calendar.googleSource && calendar.googleWritable);
  return writable.find(calendar => calendar.id === saved) ?? writable.find(calendar => calendar.name.trim().toLowerCase() === 'dono');
}
