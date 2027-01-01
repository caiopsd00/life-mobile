import { type Calendar, changeEntryAlert, type CreationDefaults, type Entry, newEventAlarm } from '../model';
import { civil, dayDiff } from '../model/dates';
import { settleEdit } from '../model/edits';
import { editImportedTiming } from '../model/icalSchedule';
import { shiftEntry } from '../model/recurringEvents';
import { newCommitment } from '../settings/creationDefaults';
import { searchKey } from '../shared/text';

/** What the panel's "Reservas para a agenda" gives: the reservations read in full, the blocks and what it could not read. */
export type PanelReservation = { code: string; checkIn: string; checkOut: string; name: string; phone: string; paidCents: number; payoutCents: number };
/** `note` is empty when the block has none, and null when the panel could not read it. */
export type PanelBlock = { uid: string; checkIn: string; checkOut: string; note: string | null };
export type PanelBookings = { reservations: PanelReservation[]; blocks: PanelBlock[]; problems: string[] };

/** The domo's check-in and check-out, the limits of each new commitment. */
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

/** "Reservas para a agenda" brings everything, as if each item were new: what the agenda already has only changes if he says so. */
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

export const shortDay = (day: string) => day.split('-').reverse().slice(0, 2).join('/');
const stay = ({ checkIn, checkOut }: { checkIn: string; checkOut: string }) => `${shortDay(checkIn)} a ${shortDay(checkOut)}`;

const stayOf = ({ startDay, endDay }: Entry) => stay({ checkIn: startDay, checkOut: endDay });

export type Booking = { key: string; label: string; entry: Entry };
export type Adjustment = Booking & { original: Entry };
/** What an answer does to the agenda. With neither, everything stays as it is. */
export type Choice = { id: string; label: string; create?: Entry; update?: Omit<Adjustment, 'key' | 'label'> };
/** What the Life does not decide alone: nothing of it goes to the agenda before he answers. */
export type Question = { key: string; label: string; about: string[]; choices: Choice[] };
/** Of the commitment made from this item or, without one, of anything else. */
export type NewId = (item?: string) => string;
export type AgendaPlan = { create: Booking[]; update: Adjustment[]; remove: Booking[]; present: { key: string; label: string }[]; ask: Question[] };

/** Whether its hours are the ones the Life gives a stay: any other is one the user set. */
const standardTime = ({ allDay, startTime, endTime }: Entry) => !allDay && startTime === checkInTime && endTime === checkOutTime;
/**
 * The commitment with what comes from its item: the name, the days, the money and, in one written by hand, the code. The hours
 * the user set stay. It stays in the agenda when cancelled, as a record, but no longer shows in the Cronograma.
 */
function adjusted(found: Entry, change: PanelChange): Entry {
  const kept = change.guest ? withMoney(found.description, change.guest) : found.description;
  const description = change.kind === 'reservation' && !found.description.includes(codeLabel) ? [kept, codeLine(change.key)].filter(Boolean).join('\n') : kept;
  const entry: Entry = { ...found, title: change.title, startDay: change.checkIn, endDay: change.checkOut, description,
    ...(standardTime(found) ? { zone: domoZone } : {}),
    ...(change.action === 'cancelled' ? { includeInTimeline: false } : isCancelled(found) ? { includeInTimeline: true } : {}) };
  return settleEdit(found, editImportedTiming(found, entry));
}

/** Said when the days change and the hours, set by him, do not. */
const ownTime = (found: Entry, entry: Entry) => !found.allDay && !standardTime(found) && stayOf(entry) !== stayOf(found)
  ? [`Fica o seu horário: entrada às ${found.startTime}, saída às ${found.endTime}`] : [];
/** What an adjustment changes in a commitment, before and after. */
function differences(found: Entry, entry: Entry) {
  const received = ({ description }: Entry) => /Você recebe: (-?R\$ [\d.]+,\d\d)/.exec(description)?.[1];
  const [before, after] = [found, entry].map(received);
  return [...stayOf(found) !== stayOf(entry) ? [`Na agenda: ${stayOf(found)}`, `Na reserva: ${stayOf(entry)}`] : [],
    ...found.title !== entry.title ? [`O nome "${found.title}" vira "${entry.title}"`] : [],
    ...before !== after ? [`Você recebe: era ${before}, agora ${after}`] : [], ...ownTime(found, entry)];
}

/** What the description of every decoration's commitment has, before the code of its reservation. */
export const decorationMark = `Decoração do ${codeLabel}`;
const decorationLine = (code: string) => `${decorationMark}${code}`;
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
 * What he may have written for this item under another name, as a nickname: on its days, or on the ones it had. A stay he closed
 * directly is nobody's reservation, but over the days of a new one he has to look at it.
 */
const lookalikes = (change: PanelChange, mine: Entry[]) => change.action === 'cancelled' ? [] : mine.filter(entry =>
  [change, change.before].some(days => days && entry.startDay === days.checkIn && entry.endDay === days.checkOut)
  && !entry.description.includes(codeLabel) && !isCancelled(entry)
  && (change.kind === 'block' || !isBlock(entry) && (change.action === 'new' || !words(entry.title).includes('fora'))));

/**
 * The commitment each item is in the agenda: by its code or, without one, by how the agenda has it, as the user wrote it by
 * hand. The same days are not the same stay: one that is another reservation's, already cancelled, or that another item of
 * this list changes stands for nobody else, and only one named after the item, the most alike, is it. The others that may be it are
 * its `doubts`: he tells. A new block closes the days, whoever they are for.
 */
function commitmentsOf(changes: PanelChange[], mine: Entry[]) {
  const found = new Map<PanelChange, Entry>();
  const taken = new Set<string>();
  const free = (change: PanelChange) => {
    const { checkIn, checkOut } = change.before ?? change;
    return mine.filter(entry => entry.startDay === checkIn && entry.endDay === checkOut && !taken.has(entry.id) && !entry.description.includes(codeLabel));
  };
  const named = (change: PanelChange) => {
    const { title } = change.before ?? change;
    const alike = free(change).flatMap(entry => { const name = namedAfter(change, entry); return name ? [{ entry, ...name }] : []; })
      .sort((a, b) => b.alike - a.alike || a.others - b.others).map(({ entry }) => entry);
    if (change.kind === 'reservation') return alike.find(entry => !isCancelled(entry) && !isBlock(entry));
    // A block that comes back is found as it was left, cancelled.
    return alike.find(entry => entry.title === title) ?? alike.find(entry => !isCancelled(entry));
  };
  const look = (items: PanelChange[], where: (change: PanelChange) => Entry | undefined) => {
    for (const change of items) {
      const entry = found.has(change) ? undefined : where(change);
      if (entry) { found.set(change, entry); taken.add(entry.id); }
    }
  };
  const newBlock = (change: PanelChange) => change.kind === 'block' && change.action === 'new';
  // The decoration's description has the reservation's code too.
  look(changes.filter(change => change.kind === 'reservation'), change => mine.find(entry => entry.description.includes(codeLine(change.key)) && !decorationCode(entry)));
  look(changes.filter(change => change.action !== 'new'), named);
  look(changes.filter(change => !newBlock(change)), named);
  const doubts = new Map(changes.filter(change => !newBlock(change) && !found.has(change))
    .map(change => [change, lookalikes(change, mine).filter(entry => !taken.has(entry.id))]));
  const doubtful = new Set([...doubts.values()].flat());
  look(changes.filter(newBlock), change => free(change).find(entry => !isCancelled(entry) && !doubtful.has(entry)));
  return { found, doubts };
}

/**
 * What the domo's agenda needs for these items, from 14:00 of the check-in to 11:00 of the check-out. One that is not there
 * is created, unless it was cancelled or he says which of his is it; a new one already there stays as it is, and on other days
 * he decides. A changed or cancelled one takes the new days and title, at the hours it has. New ones go to the Cronograma, in
 * person, with the agenda's own notifications. A cancelled one leaves the Cronograma and stays in the agenda, as money came in;
 * only one refunded in full leaves the agenda, and one that stands again comes back to the Cronograma. Its decoration is
 * another matter: it stays until the user deletes it.
 */
export function planChanges(changes: PanelChange[], calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: NewId): AgendaPlan {
  const mine = agenda.filter(entry => entry.calendarId === calendar.id && entry.kind === 'event' && entry.frequency === 'none');
  const { found: commitments, doubts } = commitmentsOf(changes, mine);
  const plan: AgendaPlan = { create: [], update: [], remove: [], present: [], ask: [] };
  for (const change of changes) {
    const { before } = change;
    const found = commitments.get(change);
    // One written by hand is told by its own title: he sees what is about to change.
    const byHand = found && change.kind === 'reservation' && !found.description.includes(codeLabel);
    // As the agenda has it: he may have moved it himself since the panel last saw it there.
    const was = found ? stayOf(found) : change.action === 'changed' && before ? stay(before) : stay(change);
    const label = `${change.title} · ${stay(change)}${was !== stay(change) ? ` (antes ${was})` : ''}${byHand && change.action !== 'new' ? `, na agenda como "${found.title}"` : ''}`;
    const description = change.guest ? reservationDescription(change.key, change.guest) : blockDescription;
    if (found && change.action === 'new' && !isCancelled(found)) {
      if (stayOf(found) === stay(change)) { plan.present.push({ key: change.key, label }); continue; }
      // He may have moved it himself, and the panel does not know that.
      const entry = adjusted(found, change);
      plan.ask.push({ key: change.key, label: change.title, about: differences(found, entry), choices: [
        { id: 'adjust', label: `Mudar para ${stay(change)}`, update: { entry, original: found } }, { id: 'keep', label: `Deixar em ${stayOf(found)}` }] });
      continue;
    }
    if (found && change.action === 'cancelled' && change.refunded) {
      const decorated = mine.some(entry => decorationCode(entry) === change.key);
      plan.remove.push({ key: change.key, label: `${label}${decorated ? '. A decoração continua na agenda.' : ''}`, entry: found });
      continue;
    }
    if (found) {
      const entry = adjusted(found, change);
      const same = (['title', 'startDay', 'endDay', 'zone', 'description', 'includeInTimeline'] as const).every(field => entry[field] === found[field]);
      if (same) plan.present.push({ key: change.key, label }); else plan.update.push({ key: change.key, label: [label, ...ownTime(found, entry)].join('. '), entry, original: found });
      continue;
    }
    if (change.action === 'cancelled') { plan.present.push({ key: change.key, label: `${label} (não estava na agenda)` }); continue; }
    const entry = newCommitment(newId(change.key), calendar, change.checkIn, defaults, { time: checkInTime, inTimeline: true });
    const own = { ...entry, zone: domoZone, title: change.title, description, endDay: change.checkOut, endTime: checkOutTime };
    const doubt = doubts.get(change) ?? [];
    if (!doubt.length) { plan.create.push({ key: change.key, label, entry: own }); continue; }
    plan.ask.push({ key: change.key, label, about: [`Já há ${doubt.length === 1 ? 'um compromisso que pode ser o mesmo' : 'compromissos que podem ser o mesmo'}. O que você usar fica com o nome e as datas ${change.kind === 'block' ? 'do bloqueio' : 'da reserva'}.`],
      choices: [...doubt.map(item => ({ id: item.id, label: `Usar "${item.title}", ${stayOf(item)}`, update: { entry: adjusted(item, change), original: item } })),
        { id: 'create', label: 'Criar outro', create: own }] });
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
export function planDecorations(plan: AgendaPlan, decorations: PanelDecoration[], calendar: Calendar, defaults: CreationDefaults, agenda: Entry[], newId: NewId): AgendaPlan {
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
    const entry = newCommitment(newId(item.key), calendar, item.day, defaults, { time: '14:00', inTimeline: true });
    next.create.push({ key: item.key, label, entry: { ...changeEntryAlert(entry, calendar, 'alarm', true), zone: domoZone, title: item.title, description, endDay: item.day, endTime: '14:30', alarms, alarmOffset: alarms[0]!.alarmOffset } });
  }
  next.create.sort((a, b) => a.entry.startDay.localeCompare(b.entry.startDay));
  return next;
}

/** Of an adjustment that takes a decoration to another day, both days. */
export function decorationMove({ original, entry }: Pick<Adjustment, 'original' | 'entry'>) {
  return decorationCode(original) && original.startDay !== entry.startDay ? { from: shortDay(original.startDay), to: shortDay(entry.startDay) } : undefined;
}

/**
 * Adds to the plan a question for each paid decoration that a change of the check-in leaves on another day. The two are not tied
 * to each other: it only goes along if he says so.
 */
export function askDecorationMoves(plan: AgendaPlan, changes: PanelChange[], calendar: Calendar, agenda: Entry[]): AgendaPlan {
  const ask = changes.flatMap(({ action, kind, key, checkIn, before }) => {
    if (kind !== 'reservation' || action === 'cancelled') return [];
    const was = before?.checkIn ?? agenda.find(entry => entry.calendarId === calendar.id && entry.description.includes(codeLine(key)) && !decorationCode(entry))?.startDay;
    if (!was || was === checkIn) return [];
    return agenda.filter(entry => entry.calendarId === calendar.id && entry.frequency === 'none' && decorationCode(entry) === key && entry.startDay !== checkIn).map((entry): Question => {
      // Another price may be going into the same commitment: the move goes over it.
      const original = plan.update.find(item => item.original.id === entry.id)?.entry ?? entry;
      const moved = shiftEntry(original, dayDiff(civil(checkIn), civil(original.startDay)) * DAY * 60_000);
      return { key: `mover:${entry.id}`, label: original.title, about: [`A reserva mudou para ${shortDay(checkIn)}, e a decoração está na agenda em ${shortDay(entry.startDay)}.`], choices: [
        { id: 'move', label: `Levar para ${shortDay(checkIn)}`, update: { original, entry: settleEdit(original, editImportedTiming(original, moved)) } },
        { id: 'keep', label: `Deixar em ${shortDay(entry.startDay)}` }] };
    });
  });
  return { ...plan, ask: [...plan.ask, ...ask] };
}

/** What a question offers: a commitment he already gave to another item of the list is not of this one too. */
export const openChoices = ({ key, choices }: Question, answers: Record<string, string>) =>
  choices.filter(({ id, update }) => !update || !Object.entries(answers).some(([other, answer]) => other !== key && answer === id && id === update.original.id));

/** The plan with what he answered in it; `ask` keeps only what still waits for an answer, without a commitment another answer took. */
export function withAnswers(plan: AgendaPlan, answers: Record<string, string>): AgendaPlan {
  const next: AgendaPlan = { ...plan, create: [...plan.create], update: [...plan.update], present: [...plan.present], ask: [] };
  for (const question of plan.ask) {
    const { key } = question;
    const choice = openChoices(question, answers).find(({ id }) => id === answers[key]);
    const label = `${question.label}: ${choice?.label}`;
    if (!choice) next.ask.push(question);
    else if (choice.create) next.create.push({ key, label, entry: choice.create });
    else if (choice.update) next.update.push({ key, label, ...choice.update });
    else next.present.push({ key, label });
  }
  return next;
}

/** What is left of a plan when part of it already went in: that part is in the agenda now, and only the panel may not know it yet. */
export function planLeft(plan: AgendaPlan, applied: Set<string>): AgendaPlan {
  const left = <T extends Booking>(items: T[]) => items.filter(item => !applied.has(item.key));
  const done = [...plan.create, ...plan.update, ...plan.remove].filter(item => applied.has(item.key)).map(({ key, label }) => ({ key, label }));
  return { create: left(plan.create), update: left(plan.update), remove: left(plan.remove), present: [...plan.present, ...done], ask: plan.ask };
}

/** The Google agendas the Life may create events in. */
export const writableCalendars = (calendars: Calendar[]) => calendars.filter(calendar => calendar.googleSource && calendar.googleWritable);

/** The domo's agenda: the one chosen before or, until then, the only one with "domo" in the name. Never a guess among several. */
/** Where the phone keeps which agenda he chose for the domo. The name stays as it was first saved, so a choice already made is kept. */
export const domoKey = 'life.air-domo.owner-calendar.v1';
export function domoCalendar(calendars: Calendar[], saved: string) {
  const writable = writableCalendars(calendars);
  const named = writable.filter(calendar => searchKey(calendar.name).includes('domo'));
  return writable.find(calendar => calendar.id === saved) ?? (named.length === 1 ? named[0] : undefined);
}
