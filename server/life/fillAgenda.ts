import { applyBookings, compareBookings } from '../../core/airDomo/bookingSync.ts';
import { domoCalendar } from '../../core/airDomo/reservations.ts';
import { recordActions } from '../../core/records/recordActions.ts';
import { creationDefaults } from '../../core/settings/creationDefaults.ts';
import { errorMessage } from '../../core/shared/text.ts';
import * as db from '../../core/storage/index.ts';

/** What the panel asks: that what this registration found goes to the agenda of the domo. `address`: where the panel is. */
export type FillCall = { id: string; run: number; address: string };

/**
 * Puts a registration of the panel in the agenda of the domo without the screen, by the same list and the same rules. With something
 * in it that only he answers, nothing at all is done. `chosen`: the agenda he chose on the phone. Gives what kept it from being
 * done, for him to read; nothing when it is done.
 */
export async function fillAgenda({ run, address }: FillCall, chosen: string, sendSoon: () => void): Promise<string | undefined> {
  const [{ calendars }, display, here] = await Promise.all([db.loadOverview(), db.loadDisplaySettings(), db.agendasKeptHere()]);
  const calendar = domoCalendar(calendars, chosen);
  // The one he chose, and no other in its place; and only what this server keeps.
  if (!calendar?.googleSource || calendar.id !== chosen && calendars.some(({ id }) => id === chosen)) return 'não sei qual é a agenda do domo. Escolha uma vez pelo Life.';
  if (!here(calendar.googleSource)) return 'a agenda do domo ainda é cuidada pelo celular.';
  const list = { address, source: { stage: 'register' as const, run }, calendar, general: creationDefaults(display?.defaults) };
  const nothing = () => undefined;
  const records = recordActions({ write: async job => { await job(); }, refresh: nothing, reload: async () => undefined, calendars, sendOutbox: sendSoon, syncNow: nothing, seriesContinued: nothing });
  try {
    const { plan } = await compareBookings(list);
    const [asks] = plan.ask;
    if (asks) return `preciso que você confira ${asks.label}.`;
    const applied = await applyBookings(list, plan, {}, {
      publish: entry => records.publish(entry, false), remove: entry => records.remove(entry),
      update: async (entry, original) => { await records.save(entry, original); return async () => undefined; },
    }, { done: nothing, adjusted: nothing });
    return applied.how === 'done' ? undefined : applied.how === 'stopped' ? applied.problem : 'a agenda mudou enquanto eu conferia.';
  } catch (error) { return errorMessage(error, 'não consegui comparar com a agenda.'); }
}
