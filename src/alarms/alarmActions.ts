import { DateTime } from 'luxon';
import { alarmSource, passedAlarmJob, type Entry, type EventAlarm } from '../model';
import * as db from '../storage';
import { alarms, ringAgainToday } from './alarms';
import { activationNotice, relativeDay } from './alarmLabels';
import { changedAlarmEntries, dismissNextRing, restoreRing, setAlarmActive } from './alarmEdits';
import type { AlarmCardState } from './alarmList';
import type { RingMove } from './move';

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

  /** The notice of rings that now wait for `at`. `stayed`: the chosen ones that could not change. */
  const changedTo = (verb: 'deslocado' | 'reativado', at: number, count: number, stayed: number, back: () => Promise<boolean>) => {
    queueChanged();
    const text = `${count === 1 && !stayed ? `${verb[0].toUpperCase()}${verb.slice(1)}` : plural(count, `despertador ${verb}`, `despertadores ${verb}s`)} para ${ringTime(at)}`;
    notify({ text: stayed ? `${text} · ${plural(stayed, 'não pôde mudar', 'não puderam mudar')}` : text, undo: async () => {
      const undone = await back();
      queueChanged();
      if (!undone) throw new Error('O horário anterior já passou.');
    } });
  };

  return {
    /** Skips the next ring of each alarm, postponed or snoozed ones included. `left`: the chosen ones that were off. */
    async dismiss(cards: AlarmCardState[], left = 0) {
      const upcoming = cards.filter(card => card.snoozedUntil === undefined);
      const job = async () => {
        // Each card skips its own day: in "Só próximos" two rings of one alarm can be chosen together.
        const changed = new Map<string, Entry>();
        for (const card of upcoming) changed.set(card.entry.id, dismissNextRing(changed.get(card.entry.id) ?? card.entry, card.alarm, card.nextDay!));
        for (const entry of changed.values()) await db.saveEntry(entry);
        await dismissRings(cards);
      };
      await (upcoming.length ? write(job) : job());
      const text = cards.length === 1 && !left ? `Toque das ${ringTime(ring(cards[0]).at)} dispensado`
        : plural(cards.length, 'despertador dispensado', 'despertadores dispensados');
      notify({ text: left ? `${text} · ${plural(left, 'já estava desligado', 'já estavam desligados')}` : text, undo: undo(upcoming, cards) });
    },
    async stopSnooze(card: AlarmCardState) {
      await dismissRings([card]);
      notify({ text: 'Soneca desativada', undo: undo([], [card]) });
    },
    /** Takes the rings to another time, earlier or later, all to the same one. */
    async move(moves: RingMove[]) {
      const moved: RingMove[] = [];
      for (const move of moves) {
        try { if (await alarms?.moveAlarm(move.source, move.at, move.to)) moved.push(move); } catch { /* Counted with the ones that stayed. */ }
      }
      if (!moved.length) throw new Error('Nenhum despertador deslocado.');
      changedTo('deslocado', moved[0].to, moved.length, moves.length - moved.length, async () => {
        let undone = true;
        for (const { source, at, to } of moved) {
          // Only this ring goes back, to the time it had: a moved one returns to its own time and stops waiting, while other
          // snoozes or moved rings of the same alarm stay. Once that time passed it keeps the new one, never lost.
          if (!(at > Date.now() && await alarms?.moveAlarm(source, to, at))) undone = false;
        }
        return undone;
      });
    },
    /** Rings once more, today at `at`, alarms whose time already passed today. Nothing changes in the agenda. */
    async ringAgain(passed: AlarmRef[], at: number) {
      const again: string[] = [];
      for (const { entry, alarm } of passed) {
        const job = passedAlarmJob(entry, alarm, DateTime.local());
        try { if (job && await ringAgainToday(job, at)) again.push(alarmSource(entry, alarm)); } catch { /* Counted with the ones that stayed. */ }
      }
      if (!again.length) throw new Error('Nenhum despertador reativado.');
      changedTo('reativado', at, again.length, passed.length - again.length, async () => {
        let undone = true;
        for (const source of again) if (!await alarms?.cancelSnooze(source)) undone = false;
        return undone;
      });
    },
    /** `waits`: every snoozed or moved ring waiting in Android; switching off dismisses all of these alarms', not only the first. */
    async setActive(cards: AlarmCardState[], active: boolean, notice: 'none' | 'text' | 'undo', waits: readonly { source: string; at: number }[] = []) {
      const pending = new Map(cards.filter(card => card.snoozedUntil !== undefined).map(card => [`${card.source}:${card.snoozedUntil}`, card]));
      for (const wait of waits) {
        const card = cards.find(item => item.source === wait.source);
        if (card) pending.set(`${wait.source}:${wait.at}`, { ...card, snoozedUntil: wait.at });
      }
      const snoozed = active ? [] : [...pending.values()];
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
    /** Takes one moved ring, waiting at `at`, back to the alarm's own time `own`; other waiting rings of the alarm stay. */
    async undoMove(source: string, at: number, own: number) {
      if (!await alarms?.moveAlarm(source, at, own)) throw new Error('O horário normal já passou.');
      queueChanged();
    },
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
