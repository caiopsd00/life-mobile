import { device } from '../device';
import { requireAgendaRead } from '../googleCalendar/sync';
import type { Calendar, CreationDefaults, Entry } from '../model';
import { hearsFirst } from '../protocol/serverActions';
import { calendarDefaults } from '../settings/creationDefaults';
import { errorMessage } from '../shared/text';
import * as db from '../storage';
import { newBookingId } from './bookingId';
import { type AgendaSource, markMapped, readRun } from './panelApi';
import {
  type Adjustment, type AgendaPlan, askDecorationMoves, bookingsAsChanges, type PanelBookings, type PanelRegistration, planChanges, planDecorations, planLeft, reservationMark, withAnswers,
} from './reservations';

/** A result of the panel, and where it goes. */
export type BookingList = { address: string; source: AgendaSource; calendar: Calendar; general: CreationDefaults };
export type Compared = { plan: AgendaPlan; problems: string[] };
/** How each thing of the list is done, by the rules of any other commitment. */
export type AgendaHands = {
  publish: (entry: Entry) => Promise<void>; update: (entry: Entry, original: Entry) => Promise<() => Promise<void>>; remove: (entry: Entry) => Promise<void>;
};

/** Only the manual flow's registration learns what went in; the test stages leave it as it is. */
export const registers = ({ stage }: AgendaSource) => stage === 'register';

/** A list still being applied after its screen was left: the next comparison waits for it, or what is on the way would come twice. */
let applying: Promise<unknown> = Promise.resolve();

/** What the panel's result still needs in the agenda, as it is now. */
export async function compareBookings(list: BookingList): Promise<Compared> {
  await applying;
  return compareNow(list);
}
async function compareNow({ address, source, calendar, general }: BookingList): Promise<Compared> {
  // What the computer just put in the agenda counts on the phone too.
  await device.server?.catchUp(hearsFirst);
  await requireAgendaRead(calendar.googleSource!);
  const { revision } = await db.loadOverview();
  const { changes, decorations, problems } = source.stage === 'sync'
    ? await readRun<PanelBookings>(address, source).then(data => ({ changes: bookingsAsChanges(data), decorations: [], problems: data.problems }))
    : await readRun<PanelRegistration>(address, source).then(data => ({ changes: data.agenda, decorations: data.decorations ?? [], problems: data.problems }));
  const days = [...changes.flatMap(change => [change, ...change.before ? [change.before] : []]), ...decorations.map(item => ({ checkIn: item.day, checkOut: item.day }))];
  // By the days, what he wrote by hand; by the code, also what he took to other days.
  const [near, coded] = days.length ? await Promise.all([
    db.loadEntriesBetween(days.map(item => item.checkIn).sort()[0]!, days.map(item => item.checkOut).sort().at(-1)!, revision), db.loadEntriesDescribed(calendar.id, reservationMark),
  ]) : [[], []];
  const agenda = [...new Map([...near, ...coded].map(entry => [entry.id, entry])).values()];
  const defaults = calendarDefaults(general, calendar);
  const newId = (item?: string) => item === undefined ? device.newId() : newBookingId(calendar.id, item);
  return { problems, plan: askDecorationMoves(planDecorations(planChanges(changes, calendar, defaults, agenda, newId), decorations, calendar, defaults, agenda, newId), changes, calendar, agenda) };
}

/** What the list says it is about to do. */
const said = ({ create, update, remove }: AgendaPlan) => JSON.stringify([create, update, remove].map(items => items.map(({ key, label }) => [key, label])));

export type Applied =
  | { how: 'done'; plan: AgendaPlan }
  /** The agenda is no longer as it was compared: nothing was done, and the list is another one. */
  | { how: 'changed'; compared: Compared }
  /** It stopped halfway: `plan` is what is left. */
  | { how: 'stopped'; plan: AgendaPlan; problem: string };
/**
 * Does what the list on screen says and tells the panel. The agenda is compared again first: the same list may have been applied
 * meanwhile on the other device. Two at the very same time are settled by the agenda itself, which does not take the same item twice.
 */
export function applyBookings(list: BookingList, shown: AgendaPlan, answers: Record<string, string>, hands: AgendaHands, tell: {
  done: (count: number) => void; adjusted: (item: Adjustment, undo: () => Promise<void>) => void;
}): Promise<Applied> {
  const result = applying.then(() => applyNow(list, shown, answers, hands, tell));
  applying = result.catch(() => undefined);
  return result;
}
async function applyNow(list: BookingList, shown: AgendaPlan, answers: Record<string, string>, { publish, update, remove }: AgendaHands, tell: Parameters<typeof applyBookings>[4]): Promise<Applied> {
  const { address, source } = list;
  const compared = await compareNow(list);
  const plan = withAnswers(compared.plan, answers);
  if (plan.ask.length || said(plan) !== said(shown)) return { how: 'changed', compared };
  const work = [
    ...plan.create.map(item => ({ key: item.key, run: () => publish(item.entry) })),
    ...plan.update.map(item => ({ key: item.key, run: async () => tell.adjusted(item, await update(item.entry, item.original)) })),
    ...plan.remove.map(item => ({ key: item.key, run: () => remove(item.entry) })),
  ];
  const keys = plan.present.map(item => item.key);
  let done = 0;
  try {
    for (const { key, run } of work) {
      tell.done(done);
      await run();
      keys.push(key);
      done++;
    }
    if (registers(source)) await markMapped(address, source.run, keys);
    return { how: 'done', plan };
  } catch (problem) {
    // What already went in is registered, so it does not come again.
    if (registers(source) && done < work.length && keys.length) await markMapped(address, source.run, keys).catch(() => undefined);
    return { how: 'stopped', plan: planLeft(plan, new Set(work.slice(0, done).map(({ key }) => key))),
      problem: `${done === work.length ? 'A agenda está certa, mas não consegui avisar o painel. Toque em Confirmar no painel.' : `Apliquei ${done} de ${work.length}.`} ${errorMessage(problem, 'Não consegui concluir.')}` };
  }
}
