import { DateTime } from 'luxon';
import type { Entry, EventAlarm } from '../model';
import * as db from '../storage';
import { alarms } from './alarms';
import { activationNotice, relativeDay } from './alarmLabels';
import { changedAlarmEntries, dismissNextRing, restoreRing, setAlarmActive } from './alarmEdits';
import type { AlarmCardState } from './alarmList';

export type AlarmNotice = { text: string; undo?: () => Promise<void> };
type AlarmRef = Pick<AlarmCardState, 'entry' | 'alarm'>;

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** "07:00" today, or "07:00 de amanhã" and "07:00 de sexta-feira" further ahead. */
const ringTime = (at: number, now = DateTime.local()) => {
  const day = relativeDay(DateTime.fromMillis(at), now);
  return `${DateTime.fromMillis(at).toFormat('HH:mm')}${day === 'Hoje' ? '' : ` de ${day.toLowerCase()}`}`;
};
const ring = ({ source, snoozedUntil, nextAt }: AlarmCardState) => ({ source, at: (snoozedUntil ?? nextAt)! });

/** What the alarm list does: each action saves the agenda, tells Android and shows a notice, with the way back when there is one. */
export function alarmActions({ write, rearm, notify, queueChanged }: {
  /** Saves, reads the agenda again and sends the new plan of alerts to Android. */
  write: (job: () => Promise<unknown>) => Promise<void>;
  /** Only reads the agenda and sends the plan, without holding the screen. */
  rearm: () => void;
  notify: (notice: AlarmNotice) => void;
  /** Android's queue changed without a change in the agenda: the list reads it again. */
  queueChanged: () => void;
}) {
  const save = async (cards: AlarmCardState[], change: (entry: Entry, alarm: EventAlarm) => Entry) => {
    for (const entry of changedAlarmEntries(cards, change)) await db.saveEntry(entry);
  };
  const dismissRings = async (cards: AlarmCardState[]) => {
    for (const { source, at } of cards.map(ring)) await alarms?.dismissAlarm(source, at);
  };
  /** Puts back the switch and the skipped day of `changed`, and in Android the rings of `dismissed`. */
  const undo = (changed: AlarmCardState[], dismissed: AlarmCardState[]) => async () => {
    await write(async () => {
      for (const id of new Set(changed.map(card => card.entry.id))) {
        const { entry } = await db.loadEntryContext(id);
        if (!entry) throw new Error('O despertador não existe mais.');
        await db.saveEntry(changed.filter(card => card.entry.id === id).reduce((current, card) => restoreRing(current, card.entry, card.alarm.id), entry));
      }
      for (const { source, at } of dismissed.map(ring)) await alarms?.undoDismissal(source, at);
    });
    queueChanged();
  };

  return {
    /** Skips the next ring of each alarm, postponed or snoozed ones included. `left`: the chosen ones that were off. */
    async dismiss(cards: AlarmCardState[], left = 0) {
      const upcoming = cards.filter(card => card.snoozedUntil === undefined);
      const job = async () => {
        await save(upcoming, (entry, alarm) => dismissNextRing(entry, alarm,
          upcoming.find(card => card.entry.id === entry.id && card.alarm.id === alarm.id)!.nextDay!));
        await dismissRings(cards);
      };
      await (upcoming.length ? write(job) : job());
      const text = cards.length === 1 && !left ? `Toque das ${ringTime(ring(cards[0]).at)} dispensado`
        : plural(cards.length, 'despertador dispensado', 'despertadores dispensados');
      notify({ text: left ? `${text} · ${plural(left, 'já estava desligado', 'já estavam desligados')}` : text, undo: undo(upcoming, cards) });
    },
    /** Ends a snooze the user already confirmed. `offerUndo`: the card may leave the list, so the notice has the way back. */
    async stopSnooze(card: AlarmCardState, offerUndo: boolean) {
      await dismissRings([card]);
      if (offerUndo) notify({ text: 'Soneca desativada', undo: undo([], [card]) });
    },
    async setActive(cards: AlarmCardState[], active: boolean, notice: 'none' | 'text' | 'undo') {
      const snoozed = active ? [] : cards.filter(card => card.snoozedUntil !== undefined);
      await write(async () => {
        await save(cards, (entry, alarm) => setAlarmActive(entry, alarm, active));
        if (active) for (const card of cards) await alarms?.restoreDispensed(card.source);
        // Kept by Android, a snooze or postponed ring comes back if the user undoes it.
        await dismissRings(snoozed);
      });
      if (notice === 'none') return;
      const [{ entry, alarm, time }] = cards;
      const text = cards.length > 1 ? `${cards.length} despertadores ${active ? 'ativados' : 'desativados'}`
        : active ? activationNotice(setAlarmActive(entry, alarm, true), alarm.id) : `Despertador das ${time} desativado`;
      notify({ text, undo: notice === 'undo' ? undo(cards, snoozed) : undefined });
    },
    /** Cancels a postponed ring; the alarm goes back to its own time when it is still ahead. */
    undoPostpone: (source: string) => write(async () => {
      await alarms?.cancelSnooze(source);
      await alarms?.restoreDispensed(source);
    }),
    edit: (cards: AlarmCardState[], change: (entry: Entry, alarm: EventAlarm) => Entry) => write(() => save(cards, change)),
    /** The alarms go one by one; undoing puts them back in the opposite order, so those of one commitment return as they were. */
    async remove(cards: AlarmRef[]) {
      const removed: Awaited<ReturnType<typeof db.removeAlarmCard>>[] = [];
      try {
        for (const { entry, alarm } of cards) removed.push(await db.removeAlarmCard(entry.id, alarm.id));
      } finally {
        if (removed.length) notify({ text: removed.length === 1 ? 'Alarme excluído' : `${removed.length} alarmes excluídos`, undo: async () => {
          for (const item of [...removed].reverse()) await db.restoreAlarmCard(item);
          rearm();
        } });
        rearm();
      }
    },
  };
}
export type AlarmActions = ReturnType<typeof alarmActions>;
