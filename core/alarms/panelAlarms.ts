import { DateTime } from 'luxon';
import { dayKey, eventAlarms, freshEntry } from '../model';
import { type AlarmCardState, clockOrder } from './alarmList';
import { relativeDay } from './alarmLabels';
import { ringLabel, type RingMove } from './move';

/**
 * An alarm of the Air Domo panel still to ring, as the phone knows it: one in snooze or, before they come out, a message of the day or
 * the list of prices of the week. The panel sets when it rings and only the panel ends it.
 */
export type PanelAlarm = {
  source: string; title: string; at: number;
  /** Its own time: when it first rang or, for the list to come, will. */
  original: number;
  /** It already rang and waits in snooze. */
  waiting: boolean;
  /** The latest it can be put off to. */
  limit?: number;
  /** Only the list of prices: what it is about. */
  text?: string;
  /** Only a message of the day, which has not called him yet: `due`, when the panel makes it ready, and `from`, the earliest it can go to. */
  routine?: { due: number; from: number };
};

/** What waits for the host on the panel, each kind with its own alarm: something to approve, a payment, or the list of prices. */
export type PanelKind = 'aprovar' | 'pagamento' | 'lista';

/** What the alarm module gives when the user opens the app from an alarm of the panel. */
export const airDomoSource = 'air-domo';
export const airDomoPrices = 'air-domo:precos';
export type PanelPlace = typeof airDomoSource | typeof airDomoPrices;
/** The alarm of the list of prices, among those of the panel. */
export const priceListSource = 'domo:lista';
const domoPrefix = 'domo:';
/** The alarm of a message of the day, followed by its name on the panel. */
export const routinePrefix = 'domo:rotina:';
export const ofRoutine = (source: string) => source.startsWith(routinePrefix);
/** Where the panel opens for one of its alarms. */
export const panelPlace = (source: string): PanelPlace => source === priceListSource ? airDomoPrices : airDomoSource;
export const ofPanel = (source: string) => source.startsWith(domoPrefix);
/** One kind can have more than one alarm, as when a message comes with another put off: `domo:aprovar:<moment>`. A message of the day is one more to approve. */
export const panelKind = (source: string) => ofRoutine(source) ? 'aprovar' : source.slice(domoPrefix.length).split(':')[0] as PanelKind;

/** The alarms of the panel among the others. They are of no agenda: nothing here is saved, and the screen filters do not hide them. */
export function withPanelAlarms(cards: AlarmCardState[], panel: PanelAlarm[], now: DateTime): AlarmCardState[] {
  if (!panel.length) return cards;
  return [...cards, ...panel.map(({ source, title, at, original, waiting, text, limit, routine }): AlarmCardState => {
    const own = DateTime.fromMillis(original).setZone(now.zone);
    const [day, time] = [dayKey(own), own.toFormat('HH:mm')];
    const entry = { ...freshEntry(source, null, day, 'alarm'), title, startDay: day, endDay: day, startTime: time, endTime: time, alarmTime: time, alarmGroup: 'Air Domo' };
    const held = waiting || at !== original;
    const list = source === priceListSource;
    return {
      key: source, entry, alarm: eventAlarms(entry)[0], source, title, time, minuteOfDay: own.hour * 60 + own.minute, active: true, canRing: true,
      ...held ? { snoozedUntil: at, original, postponedFrom: waiting ? undefined : original } : { nextAt: at, nextDay: day },
      dayLabel: relativeDay(own, now),
      panel: { kind: panelKind(source), place: panelPlace(source), limit, routine,
        note: routine ? `Mensagem pronta às ${DateTime.fromMillis(routine.due).setZone(now.zone).toFormat('HH:mm')}. Só sai com o seu toque.` : [text, list ? 'Toca até você responder todas as noites.' : 'Toca até você resolver no painel.'].filter(Boolean).join(' ') },
    };
  })].sort(clockOrder);
}

/** Why an alarm of the panel cannot go to `to`, or nothing when it can. */
export function whyNotMove({ panel, original, nextAt }: AlarmCardState, to: number, now: DateTime) {
  if (!panel) return;
  if (panel.routine && (to < panel.routine.from || to > panel.limit!)) return 'A mensagem é desse dia: escolha um horário do mesmo dia.';
  if (panel.kind === 'lista' && to < (original ?? nextAt!)) return 'Para tocar antes, mude o dia ou a hora da lista na aba Preços do painel.';
  if (panel.limit !== undefined && to > panel.limit) return `Dá para adiar no máximo para ${ringLabel(panel.limit, now)}.`;
}

/** A guest's message, a payment or the list of prices among the alarms going to another time, which then stays quiet until `to`. */
export type UrgentMove = { source: string; title: string; at: number; to: number };

/** An alarm of the panel that already called him, or the list of prices: a message of the day is not urgent before its hour. */
export const isUrgent = ({ panel }: Pick<AlarmCardState, 'panel'>) => !!panel && !panel.routine;
/** The urgent ones of these moves, whose time changes. */
export function urgentMoves(cards: AlarmCardState[], moves: RingMove[]): UrgentMove[] {
  const titles = new Map(cards.filter(isUrgent).map(card => [card.source, card.title]));
  return moves.flatMap(({ source, at, to }) => titles.has(source) ? [{ source, title: titles.get(source)!, at, to }] : []);
}

/** Why some of these alarms cannot go to `to`, saying which one. */
export function whyNotMoveAll(cards: AlarmCardState[], to: number, now: DateTime) {
  for (const card of cards) {
    const why = whyNotMove(card, to, now);
    if (why) return `${card.title}: ${why[0].toLowerCase()}${why.slice(1)}`;
  }
}
