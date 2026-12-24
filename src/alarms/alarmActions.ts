import { DateTime } from 'luxon';
import { alarmSource, type Calendar, type Entry, entryAlerts, type EventAlarm, eventAlarms, keepsRing, passedAlarmJob } from '../model';
import * as db from '../storage';
import { alarms, configureAlerts, ringAgainToday } from './alarms';
import { activationNotice, relativeDay } from './alarmLabels';
import { dismissNextRing, restoreRing, setAlarmActive } from './alarmEdits';
import type { AlarmCardState } from './alarmList';
import type { RingMove } from './move';

export type AlarmNotice = { text: string; undo?: () => Promise<void> };
type AlarmRef = Pick<AlarmCardState, 'entry' | 'alarm'>;
type Ring = { source: string; at: number };

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** "07:00" today, or "07:00 de amanhã" and "07:00 de sexta-feira" further ahead. */
const ringTime = (at: number, now = DateTime.local()) => {
  const day = relativeDay(DateTime.fromMillis(at), now);
  return `${DateTime.fromMillis(at).toFormat('HH:mm')}${day === 'Hoje' ? '' : ` de ${day.toLowerCase()}`}`;
};
const ring = ({ source, snoozedUntil, nextAt }: AlarmCardState): Ring => ({ source, at: (snoozedUntil ?? nextAt)! });
const sameRing = (a: Ring) => (b: Ring) => a.source === b.source && a.at === b.at;
/** Every ring of these alarms that waits in Android, also behind the one that rings, and not only the next one the list shows. */
const waiting = (cards: AlarmRef[]) => {
  const sources = new Set(cards.map(({ entry, alarm }) => alarmSource(entry, alarm)));
  return (alarms?.heldRings() ?? []).filter(({ source }) => sources.has(source));
};

/** What the alarm list does: each action saves the agenda, tells Android and shows a notice, with the way back when there is one. */
export function alarmActions({ write, rearm, notify, queueChanged }: {
  /** Saves, reads the agenda again and sends the new plan of alerts to Android. */
  write: (job: () => Promise<unknown>) => Promise<void>;
  /** Only reads the agenda and sends the plan, without holding the screen. */
  rearm: () => void;
  /** Without a notice, takes away the one on screen. */
  notify: (notice?: AlarmNotice) => void;
  /** Android's queue changed without a change in the agenda: the list reads it again. */
  queueChanged: () => void;
}) {
  /**
   * Changes the records of these alarms as they are now: the list can be behind Google, or behind a tap just before. Alarms of one
   * commitment change together. Gives the cards back with the record each one had; one that no longer exists is not created again.
   */
  const save = async <Card extends AlarmRef>(cards: Card[], change: (entry: Entry, card: Card) => Entry): Promise<Card[]> => {
    const changed: Card[] = [];
    for (const id of new Set(cards.map(card => card.entry.id))) {
      const own = cards.filter(card => card.entry.id === id);
      const before = await db.changeEntry(id, entry => own.reduce(change, entry));
      if (before) changed.push(...own.map(card => ({ ...card, entry: before })));
    }
    if (!changed.length) throw new Error('O despertador não existe mais.');
    return changed;
  };
  const bringBack = async (rings: Ring[]) => { for (const { source, at } of rings) await alarms?.undoDismissal(source, at); };
  /**
   * Turns these rings off in Android, which keeps them for "Desfazer", and then makes the change that goes along: made first, its
   * plan could drop them for good. The change receives the ones now silent, without any that already rings; if it fails, they wait again.
   */
  const silence = async <T>(rings: Ring[], change: (silent: Ring[]) => Promise<T>): Promise<T> => {
    const silent: Ring[] = [];
    try {
      // One further ahead than what Android has is not found there either, but does not ring: the agenda alone skips it.
      for (const item of rings) if (await alarms?.dismissAlarm(item.source, item.at) || !alarms?.heldRings().some(sameRing(item))) silent.push(item);
      return await change(silent);
    } catch (error) {
      await bringBack(silent);
      throw error;
    }
  };
  /** Puts back the switch and the skipped day of `changed`, as `save` gave them, and in Android the rings turned off. */
  const undo = (changed: AlarmRef[], silent: Ring[]) => async () => {
    await write(async () => {
      if (changed.length) await save(changed, (entry, { entry: before, alarm }) => restoreRing(entry, before, alarm.id));
      await bringBack(silent);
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
      let silent: Ring[] = [];
      let changed: AlarmRef[] = [];
      const job = () => silence(cards.map(ring), async rings => {
        silent = rings;
        // One that already rings keeps its day: without it, its snooze would end.
        const upcoming = cards.filter(card => card.snoozedUntil === undefined && rings.some(sameRing(ring(card))));
        // Each card skips its own day: in "Só próximos" two rings of one alarm can be chosen together.
        if (upcoming.length) changed = await save(upcoming, (entry, { alarm, nextDay }) => dismissNextRing(entry, alarm, nextDay!));
      });
      await (cards.some(card => card.snoozedUntil === undefined) ? write(job) : job());
      const ringing = cards.length - silent.length;
      if (!silent.length) { notify({ text: ringing === 1 ? 'Já está tocando' : 'Já estão tocando' }); return; }
      const text = cards.length === 1 && !left ? `Toque das ${ringTime(silent[0].at)} dispensado`
        : plural(silent.length, 'despertador dispensado', 'despertadores dispensados');
      notify({ text: [text, ringing && plural(ringing, 'já está tocando', 'já estão tocando'), left && plural(left, 'já estava desligado', 'já estavam desligados')]
        .filter(Boolean).join(' · '), undo: undo(changed, silent) });
    },
    async stopSnooze(card: AlarmCardState) {
      const silent = await silence([ring(card)], async rings => rings);
      notify(silent.length ? { text: 'Soneca desativada', undo: undo([], silent) } : { text: 'Já está tocando' });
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
    async setActive(cards: AlarmCardState[], active: boolean, notice: 'none' | 'text' | 'undo') {
      let silent: Ring[] = [];
      let changed: AlarmCardState[] = [];
      await write(() => silence(active ? [] : waiting(cards), async rings => {
        silent = rings;
        changed = await save(cards, (entry, { alarm }) => setAlarmActive(entry, alarm, active));
        if (active) for (const { source } of changed) await alarms?.restoreDispensed(source);
      }));
      // The "Desfazer" of the change before would bring this alarm back as it was before both.
      if (notice === 'none') { notify(); return; }
      const [{ entry, alarm, time }] = changed;
      const text = changed.length > 1 ? `${changed.length} despertadores ${active ? 'ativados' : 'desativados'}`
        : active ? activationNotice(setAlarmActive(entry, alarm, true), alarm.id) : `Despertador das ${time} desativado`;
      notify({ text, undo: notice === 'undo' ? undo(changed, silent) : undefined });
    },
    /** Takes one moved ring, waiting at `at`, back to the alarm's own time `own`; other waiting rings of the alarm stay. */
    async undoMove(source: string, at: number, own: number) {
      if (!await alarms?.moveAlarm(source, at, own)) throw new Error('O horário normal já passou.');
      queueChanged();
    },
    edit: (cards: AlarmCardState[], change: (entry: Entry, alarm: EventAlarm) => Entry) => write(() => save(cards, (entry, { alarm }) => change(entry, alarm))),
    /**
     * Makes an edit that can take away rings that wait, as another time does, and gives how they come back when it is undone.
     * Those whose own time passed would be lost: they are turned off before it, as when the alarm is deleted. One moved that is
     * still ahead rings at its own time again with the record of before, and only then moves.
     */
    async editingRings(before: Entry, after: Entry, calendar: Calendar | undefined, edit: () => Promise<void>) {
      const rings = entryAlerts(after, calendar).alarm ? eventAlarms(after) : [];
      const lost = waiting(eventAlarms(before).map(alarm => ({ entry: before, alarm }))).filter(({ source, original, again }) => {
        const alarm = rings.find(item => alarmSource(after, item) === source && (again || item.alarmEnabled !== false));
        return !alarm || !keepsRing(after, alarm, original, again);
      });
      const ahead = lost.filter(({ original }) => original > Date.now());
      const passed = await silence(lost.filter(item => !ahead.includes(item)), async silent => { await edit(); return silent; });
      return async () => {
        if (!lost.length) return;
        await configureAlerts();
        for (const { source, original, at } of ahead) await alarms?.moveAlarm(source, original, at);
        await bringBack(passed);
        queueChanged();
      };
    },
    /** The alarms go one by one; undoing puts them back in the opposite order, so those of one commitment return as they were. */
    async remove(cards: AlarmRef[]) {
      const removed: { item: Awaited<ReturnType<typeof db.removeAlarmCard>>; silent: Ring[] }[] = [];
      try {
        for (const card of cards) {
          removed.push(await silence(waiting([card]), async silent => ({ item: await db.removeAlarmCard(card.entry.id, card.alarm.id), silent })));
        }
      } finally {
        if (removed.length) notify({ text: removed.length === 1 ? 'Alarme excluído' : `${removed.length} alarmes excluídos`, undo: async () => {
          try {
            for (const { item, silent } of [...removed].reverse()) {
              await db.restoreAlarmCard(item);
              await bringBack(silent);
            }
          } finally { rearm(); }
        } });
        rearm();
      }
    },
  };
}
export type AlarmActions = ReturnType<typeof alarmActions>;
