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

const codeLabel = 'Código Airbnb: ';
const codeLine = (code: string) => `${codeLabel}${code}`;
/** What the description of every reservation the panel knows has, for the domo's agenda to be searched by it. */
export const reservationMark = codeLabel;
const blockDescription = 'Bloqueio do Airbnb';
/** The domo's own time zone: the phone may be in another one. */
const domoZone = 'America/Sao_Paulo';
const reservationDescription = (code: string, guest: NonNullable<PanelChange['guest']>) =>
  [`Telefone: ${guest.phone}`, `O hóspede pagou: ${brl(guest.paidCents)}`, `Você recebe: ${brl(guest.payoutCents)}`, codeLine(code)].join('\n');
/** With other dates or a cancellation the money may change; whatever else the description has stays. */
const withMoney = (description: string, guest: NonNullable<PanelChange['guest']>) => description
  .replace(/(O hóspede pagou: )-?R\$ [\d.]+,\d\d/, (_, label: string) => `${label}${brl(guest.paidCents)}`)
  .replace(/(Você recebe: )-?R\$ [\d.]+,\d\d/, (_, label: string) => `${label}${brl(guest.payoutCents)}`);
const isCancelled = ({ title }: { title: string }) => /\(cancelad[ao]\)/i.test(title);
const isBlock = ({ title, description }: Entry) => description === blockDescription || /\bbloqueio\b/i.test(title);

const shortDay = (day: string) => day.split('-').reverse().slice(0, 2).join('/');
const stay = ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => `${shortDay(checkIn)} a ${shortDay(checkOut)}`;

export type Booking = { key: string; label: string; entry: Entry };
export type Adjustment = Booking & { original: Entry };
export type AgendaPlan = { create: Booking[]; update: Adjustment[]; remove: Booking[]; present: { key: string; label: string }[] };

const decorationLine = (code: string) => `Decoração do ${codeLine(code)}`;
/** The reservation a decoration's commitment is of; none for any other commitment. */
export const decorationCode = ({ description }: Pick<Entry, 'description'>) => /Decoração do Código Airbnb: (\w+)/.exec(description)?.[1];

const words = (text: string): string[] => searchKey(text).match(/[\p{L}\p{N}]+/gu) ?? [];
/** What he may write beside a guest's name, never taken for a surname. */
const stayWords = new Set(['airbnb', 'reserva', 'domo', 'chale', 'casal']);
/**
 * How many words of this item's name a commitment written by hand has, or 1 for a block that says it is one, and how many of
 * others: the same days alone may be anybody's. None without the first name, or with another surname after it.
 */
function namedAfter(change: PanelChange, entry: Entry) {
  if (change.kind === 'block' && isBlock(entry)) return { alike: 1, others: 0 };
  const title = words(entry.title);
  // Who left Airbnb, or took the block out of there, may have closed the same days directly.
  if (title.includes('fora') && (change.kind === 'reservation' || change.action === 'cancelled')) return;
  const names = [change.guest?.name, change.before?.title, change.title].map(name => words((name ?? '').replace(/\(.*/, '')));
  const known = new Set(names.flat());
  const surname = names.some(name => name.length > 1);
  const found = names.some(name => name.length > 1 && name.every(word => title.includes(word)))
    || names.some(([first]) => first !== undefined && title.includes(first) && !(surname && otherSurname(entry.title, first, known)));
  return found ? { alike: title.filter(word => known.has(word)).length, others: title.filter(word => !known.has(word) && !stayWords.has(word)).length } : undefined;
}
/** Whether the title goes on from this first name with a surname, or its initial, that the guest does not have. */
function otherSurname(title: string, first: string, known: Set<string>) {
  const named = title.replace(/ +[\p{L}\p{M}]+/gu, word => stayWords.has(searchKey(word)) ? '' : word);
  const found = [...named.matchAll(/([\p{L}\p{N}\p{M}]+)(?= +(\p{Lu}[\p{L}\p{M}]*)|)/gu)].find(([, word]) => searchKey(word!) === first);
  const next = found?.[2] && searchKey(found[2]);
  return !!next && ![...known].some(word => word.startsWith(next));
}

/**
 * The commitment each item is in the agenda: by its code or, without one, by how the agenda has it, as the user wrote it by
 * hand. The same days are not the same stay: one that is another reservation's, already cancelled, or that another item of
 * this list changes stands for nobody else, and only one named after the item, the most alike, is changed or deleted with it.
 */
function commitmentsOf(changes: PanelChange[], mine: Entry[]) {
  const found = new Map<PanelChange, Entry>();
  const taken = new Set<string>();
  const onDays = (change: PanelChange) => {
    const { checkIn, checkOut, title } = change.action === 'new' ? change : change.before ?? change;
    const there = mine.filter(entry => entry.startDay === checkIn && entry.endDay === checkOut && !taken.has(entry.id) && !entry.description.includes(codeLabel));
    const free = change.action === 'new' ? there : there.flatMap(entry => { const name = namedAfter(change, entry); return name ? [{ entry, ...name }] : []; })
      .sort((a, b) => b.alike - a.alike || a.others - b.others).map(({ entry }) => entry);
    if (change.kind === 'reservation') return free.find(entry => !isCancelled(entry) && !isBlock(entry));
    // A block that comes back is found as it was left, cancelled.
    return free.find(entry => entry.title === title && (change.action !== 'new' || !isCancelled(entry))) ?? free.find(entry => !isCancelled(entry));
  };
  const look = (items: PanelChange[], where: (change: PanelChange) => Entry | undefined) => {
    for (const change of items) {
      const entry = found.has(change) ? undefined : where(change);
      if (entry) { found.set(change, entry); taken.add(entry.id); }
    }
  };
  // The decoration's description has the reservation's code too.
  look(changes.filter(change => change.kind === 'reservation'), change => mine.find(entry => entry.description.includes(codeLine(change.key)) && !decorationCode(entry)));
  look(changes.filter(change => change.action !== 'new'), onDays);
  look(changes, onDays);
  return found;
}

/**
 * What the domo's agenda needs for these items, from 14:00 of the check-in to 11:00 of the check-out. One that is not there
 * is created, unless it was cancelled; a new one already there stays as it is. A changed or cancelled one takes the new days
 * and title. New ones go to the Cronograma, in person, with the agenda's own notifications. A cancelled one leaves the
 * Cronograma and stays in the agenda, as money came in; only one refunded in full leaves the agenda, and one that stands
 * again comes back to the Cronograma. Its decoration is another matter: it stays until the user deletes it.
 */
export function planChanges(changes: PanelChange[], calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: () => string): AgendaPlan {
  const mine = agenda.filter(entry => entry.calendarId === calendar.id && entry.kind === 'event' && entry.frequency === 'none');
  const commitments = commitmentsOf(changes, mine);
  const plan: AgendaPlan = { create: [], update: [], remove: [], present: [] };
  for (const change of changes) {
    const { before } = change;
    const found = commitments.get(change);
    // One written by hand is told by its own title: he sees what is about to change.
    const byHand = found && change.kind === 'reservation' && !found.description.includes(codeLabel);
    const label = `${change.title} · ${stay(change)}${before && change.action === 'changed' && stay(before) !== stay(change) ? ` (antes ${stay(before)})` : ''}${byHand && change.action !== 'new' ? `, na agenda como "${found.title}"` : ''}`;
    const description = change.guest ? reservationDescription(change.key, change.guest) : blockDescription;
    if (found && change.action === 'new' && !isCancelled(found)) { plan.present.push({ key: change.key, label }); continue; }
    if (found && change.action === 'cancelled' && change.refunded) {
      const decorated = mine.some(entry => decorationCode(entry) === change.key);
      plan.remove.push({ key: change.key, label: `${label}${decorated ? '. A decoração continua na agenda.' : ''}`, entry: found });
      continue;
    }
    if (found) {
      const cancelled = change.action === 'cancelled';
      const kept = change.guest ? withMoney(found.description, change.guest) : found.description;
      // It stays in the agenda, as a record, but no longer shows in the Cronograma.
      const entry = { ...found, title: change.title, startDay: change.checkIn, startTime: checkInTime, endDay: change.checkOut, endTime: checkOutTime, zone: domoZone,
        description: byHand ? [kept, codeLine(change.key)].filter(Boolean).join('\n') : kept, ...(cancelled ? { includeInTimeline: false } : isCancelled(found) ? { includeInTimeline: true } : {}) };
      const same = (['title', 'startDay', 'startTime', 'endDay', 'endTime', 'zone', 'description', 'includeInTimeline'] as const).every(field => entry[field] === found[field]);
      if (same) plan.present.push({ key: change.key, label }); else plan.update.push({ key: change.key, label, entry, original: found });
      continue;
    }
    if (change.action === 'cancelled') { plan.present.push({ key: change.key, label: `${label} (não estava na agenda)` }); continue; }
    const entry = newCommitment(newId(), calendar, change.checkIn, defaults, { time: checkInTime, inTimeline: true });
    plan.create.push({ key: change.key, label, entry: { ...entry, zone: domoZone, title: change.title, description, endDay: change.checkOut, endTime: checkOutTime } });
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
    next.create.push({ key: item.key, label, entry: { ...changeEntryAlert(entry, calendar, 'alarm', true), zone: domoZone, title: item.title, description, endDay: item.day, endTime: '14:30', alarms, alarmOffset: alarms[0]!.alarmOffset } });
  }
  next.create.sort((a, b) => a.entry.startDay.localeCompare(b.entry.startDay));
  return next;
}

/** What is left of a plan when part of it already went in: that part is in the agenda now, and only the panel may not know it yet. */
export function planLeft(plan: AgendaPlan, applied: Set<string>): AgendaPlan {
  const left = <T extends Booking>(items: T[]) => items.filter(item => !applied.has(item.key));
  const done = [...plan.create, ...plan.update, ...plan.remove].filter(item => applied.has(item.key)).map(({ key, label }) => ({ key, label }));
  return { create: left(plan.create), update: left(plan.update), remove: left(plan.remove), present: [...plan.present, ...done] };
}

/** The Google agendas the Life may create events in. */
export const writableCalendars = (calendars: Calendar[]) => calendars.filter(calendar => calendar.googleSource && calendar.googleWritable);

/** The domo's agenda: the one chosen before or, until then, the only one with "domo" in the name. Never a guess among several. */
export function domoCalendar(calendars: Calendar[], saved: string) {
  const writable = writableCalendars(calendars);
  const named = writable.filter(calendar => searchKey(calendar.name).includes('domo'));
  return writable.find(calendar => calendar.id === saved) ?? (named.length === 1 ? named[0] : undefined);
}
