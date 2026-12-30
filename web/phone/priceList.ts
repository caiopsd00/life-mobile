import { readPanelAddress } from '../../core/airDomo/address';
import { type PriceList, putOffPriceList, readPriceList } from '../../core/airDomo/panelApi';
import { priceListSource, type PanelAlarm } from '../../core/alarms/panelAlarms';

/** The next list of prices, as the panel last told: while it does not answer, that one stays. */
let list: PriceList | null = null;
/** Until when the phone, which asks the panel every few minutes, may not know of the last change made here. */
let phoneKnowsAt = 0;
const phoneAsks = 5 * 60_000;

/** Asks the panel again; tells whether something changed. */
export async function askPriceList() {
  const next = await readPriceList(await readPanelAddress());
  const changed = JSON.stringify(next) !== JSON.stringify(list);
  list = next;
  return changed;
}

const ringsAt = ({ own, until }: PriceList) => until ?? own;
/** Only the ones still to ring: the snoozes of the other alarms of the panel are known only on the phone. */
export function panelAlarms(): PanelAlarm[] {
  const now = Date.now();
  if (!list || ringsAt(list) <= now) return [];
  const { title, text, own, limit } = list;
  return [{ source: priceListSource, title, at: ringsAt(list), original: own, waiting: own <= now, text, limit }];
}

/** The panel is who puts it off, and the phone hears of it there. False when it no longer waits for `at`, as when the phone put it off meanwhile. */
export async function movePriceList(at: number, to: number) {
  await askPriceList();
  if (!list || ringsAt(list) !== at) return false;
  const until = to === list.own ? null : to;
  await putOffPriceList(await readPanelAddress(), until);
  list = { ...list, until };
  const now = Date.now();
  phoneKnowsAt = Math.min(at, to) - now <= 3 * phoneAsks ? now + phoneAsks : 0;
  return true;
}

/** What to say while one about to ring may still ring on the phone as it was. */
export const priceListText = () => Date.now() < phoneKnowsAt ? 'O celular pode levar 5 minutos para saber do novo horário da lista de preços.' : undefined;
