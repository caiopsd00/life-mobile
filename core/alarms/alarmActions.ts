import { DateTime } from 'luxon';
import {
  alarmOfSource, alarmPauseWindow, alarmSource, alertZone, type Calendar, dayKey, type Entry, entryAlerts, type EventAlarm, eventAlarms, isAlarmPaused, keepsRing, passedAlarmJob, repeats,
} from '../model';
import type { AskedOrder } from '../protocol/alarmOrders';
import { wentToOtherDays } from '../shared/takenOver';
import * as db from '../storage';
import { device } from '../device';
import { configureAlerts, restoreSavedAlarm, ringAgainToday } from './alarms';
import { ringAmong } from './plan';
import { relativeDay } from './alarmLabels';
import { changedAlarms, dismissNextRing, onItsRing, setAlarmActive, willRing, withoutEventAlarm } from './alarmEdits';
import type { AlarmCardState, Snooze } from './alarmList';
import { type AlarmRef, seriesAlarms, sourceOf } from './alarmSeries';
import type { RingMove } from './move';
import { ofPanel, ofRoutine, panelKind } from './panelAlarms';
import { messageDue, moveRing } from './routineAlarms';
import { activationNotice, changedNotice, type QuietScope, silentLabel } from './quiet';

/** `leave`: the notice went away without its "Desfazer", or with it, which then has already begun. */
export type AlarmNotice = { text: string; undo?: () => Promise<void>; leave?: () => void; /** For every page: it is not only of what the alarms and the agenda show. */ everywhere?: boolean };
type Ring = { source: string; at: number };

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** "07:00" today, or "07:00 de amanhã" and "07:00 de sexta-feira" further ahead. */
const ringTime = (at: number, now = DateTime.local()) => {
  const day = relativeDay(DateTime.fromMillis(at), now);
  return `${DateTime.fromMillis(at).toFormat('HH:mm')}${day === 'Hoje' ? '' : ` de ${day.toLowerCase()}`}`;
};
/** The ring a card is about: the one "Não perturbe" keeps, never the next day's behind it. */
const ring = ({ source, kept, snoozedUntil, nextAt }: AlarmCardState): Ring => ({ source, at: (kept ?? snoozedUntil ?? nextAt)! });
/** That ring still comes from the agenda: only skipping its day there turns it off for good. */
const comesFromAgenda = ({ kept, snoozedUntil }: AlarmCardState) => kept === undefined && snoozedUntil === undefined;
const sameRing = (a: Ring) => (b: Ring) => a.source === b.source && a.at === b.at;
/**
 * Every ring of the alarms of `before` that waits in Android, also behind the one that rings, and that the change takes away. A pause
 * counts by when the ring would sound, as Android judges it.
 */
function lostRings({ before, after }: db.EntryEdit, calendar?: Calendar) {
  const own = new Set(eventAlarms(before).map(alarm => alarmSource(before, alarm)));
  const kept = after && entryAlerts(after, calendar).alarm ? eventAlarms(after) : [];
  return (device.alarms?.heldRings() ?? []).filter(({ source, at, original, again, zone }) => {
    const alarm = kept.find(item => alarmSource(after!, item) === source && (again || item.alarmEnabled !== false));
    return own.has(source) && (!alarm || !keepsRing(after!, alarm, original, again, zone)
      || isAlarmPaused(alarmPauseWindow(alarm, alertZone(after!, DateTime.local())), at));
  });
}

/** The record after the change of each of these alarms that is in it; nothing when one of them deletes it. */
const applied = <Card extends AlarmRef>(entry: Entry, cards: Card[], change: (entry: Entry, card: Card) => Entry | undefined) =>
  cards.reduce<Entry | undefined>((current, card) => card.entry.id === entry.id && current ? change(current, card) : current, entry);

/** What the alarm list does: each action saves the agenda, tells Android and shows a notice, with the way back when there is one. */
export function alarmActions({ write, calendars, notify, queueChanged }: {
  /** Saves, reads the agenda again and sends the new plan of alerts to Android. */
  write: (job: () => Promise<unknown>) => Promise<void>;
  calendars: Calendar[];
  /** Without a notice, takes away the one on screen. */
  notify: (notice?: AlarmNotice) => void;
  /** Android's queue changed without a change in the agenda: the list reads it again. */
  queueChanged: () => void;
}) {
  /**
   * Changes the records of these alarms as they are now: the list can be behind Google, or behind a tap just before. Alarms of one
   * commitment change together. Without a record left to change, it fails.
   */
  const save = async <Card extends AlarmRef>(cards: Card[], change: (entry: Entry, card: Card) => Entry | undefined, along?: AskedOrder[]) => {
    const edits = await db.changeEntries(cards.map(card => card.entry.id), entry => applied(entry, cards, change), along);
    if (!edits.length) throw new Error('O despertador não existe mais.');
    return edits;
  };
  const bringBack = async (rings: Ring[]) => { for (const { source, at } of rings) await device.alarms?.undoDismissal(source, at); };
  /**
   * Turns these rings off in Android, which keeps them for "Desfazer", and then makes the change that goes along: made first, its
   * plan could drop them for good. The change receives the ones now silent, without any that already rings; if it fails, they wait again.
   */
  const silence = async <T>(rings: Ring[], change: (silent: Ring[]) => Promise<T>): Promise<T> => {
    const silent: Ring[] = [];
    try {
      // One further ahead than what Android has is not found there either, but does not ring: the agenda alone skips it.
      for (const item of rings) if (await device.alarms?.dismissAlarm(item.source, item.at) || !device.alarms?.heldRings().some(sameRing(item))) silent.push(item);
      return await change(silent);
    } catch (error) {
      await bringBack(silent);
      throw error;
    }
  };
  /**
   * The same for a change that takes `along` with it what the alarms do, where they are of another device: with the network gone between
   * the two, an alarm would stay on in the agenda without its ring. `also`: what else goes along there.
   */
  const silenceAlong = async <T>(rings: Ring[], change: (silent: Ring[], along?: AskedOrder[]) => Promise<T>, also = async () => {}): Promise<T> => {
    let silent: Ring[] = [];
    const along = await device.alarms?.gather?.(async () => { await silence(rings, async off => { silent = off; }); await also(); });
    return along ? change(silent, along) : silence(rings, change);
  };
  /** Takes back what `save` changed, and in Android brings back the rings turned off. */
  const undo = (edits: db.EntryEdit[], silent: Ring[]) => async () => {
    const along = await device.alarms?.gather?.(() => bringBack(silent));
    await write(async () => { await db.undoEntries(edits, along); if (!along) await bringBack(silent); });
    queueChanged();
  };
  /**
   * How the rings a change takes away return once it is undone: by `back`, if it is given, which answers false when nothing went back.
   * The ones in `passed`, whose own time is over or that were already due, as one "Não perturbe" keeps, have to be turned off along with it.
   */
  const wayBack = (lost: Snooze[], wakes: (source: string) => boolean, off: string[] = []) => {
    const ahead = lost.filter(({ source, original, at }) => original > Date.now() && at > Date.now() && !off.includes(source));
    const passed = lost.filter(item => !ahead.includes(item));
    const dispensed = (device.alarms?.dispensed() ?? []).filter(({ source }) => wakes(source));
    const nothing = !lost.length && !dispensed.length;
    const rings = async () => {
      if (nothing) return;
      await configureAlerts();
      for (const { source, original, at } of ahead) await device.alarms?.moveAlarm(source, original, at);
      for (const { source, at } of dispensed) await device.alarms?.dispenseAgain(source, at);
      await bringBack(passed);
    };
    return { passed, bringRingsBack: async (back?: (along?: AskedOrder[]) => Promise<unknown>) => {
      const along = back && await device.alarms?.gather?.(rings);
      if (await back?.(along) === false) return;
      if (!along) await rings();
      if (!nothing) queueChanged();
    } };
  };
  /**
   * Makes an edit that can take away rings that wait, as another time does, and gives how Android goes back to what it had when the
   * edit is undone. The rings whose own time passed would be lost: they are turned off before it, as all those of an alarm in `off`.
   * One moved that is still ahead rings at its own time again with the record of before, and only then moves. The one that rings now
   * goes on, unless its commitment was finished: Android then turned it off, and brings it back too.
   * The edit calls `wake` before the plan goes: a ring of the alarms in `on` that had been dismissed counts again.
   * `whole`: it takes to the agenda what the alarms do `along` with it, when that is given.
   */
  const editingRings = async (edits: db.EntryEdit[], edit: (wake: () => Promise<void>, along?: AskedOrder[]) => Promise<void>, { on, off = [], whole }: { on?: string[]; off?: string[]; whole?: boolean } = {}) => {
    const lost = edits.flatMap(item => lostRings(item, calendars.find(({ id }) => id === item.after?.calendarId)))
      .concat((device.alarms?.heldRings() ?? []).filter(({ source }) => off.includes(source))).filter((item, index, all) => all.findIndex(sameRing(item)) === index);
    const woken = on ?? edits.flatMap(({ before, after }) => after ? changedAlarms(before, after).map(alarm => alarmSource(after, alarm)) : []);
    const { passed, bringRingsBack } = wayBack(lost, source => woken.includes(source), off);
    const wake = async () => { for (const source of woken) await restoreSavedAlarm(source); };
    if (whole) await silenceAlong(passed, (_silent, along) => edit(along ? async () => undefined : wake, along), wake);
    else await silence(passed, () => edit(wake));
    return bringRingsBack;
  };
  /**
   * The same for a change already made to several records of a series, before its plan goes: a ring that a new part or a day kept
   * apart takes over is not lost. Gives how Android goes back to what it had.
   */
  const settlingRings = async (changes: db.RecordChange[]) => {
    const before = new Set(changes.flatMap(change => change.before ? [change.id] : []));
    const now = changes.flatMap(({ after }) => after && entryAlerts(after, calendars.find(({ id }) => id === after.calendarId)).alarm ? [after] : []);
    const ofSeries = (source: string) => before.has(alarmOfSource(source).entryId);
    const lost = (device.alarms?.heldRings() ?? []).filter(({ source, at, original, again, zone }) => {
      if (!ofSeries(source)) return false;
      const found = wentToOtherDays(alarmOfSource(source).entryId) ? undefined : ringAmong(now, source, original, again, zone);
      return !found || isAlarmPaused(alarmPauseWindow(found.alarm, alertZone(found.entry, DateTime.local())), at);
    });
    const { passed, bringRingsBack } = wayBack(lost, ofSeries);
    await silence(passed, async () => undefined);
    return bringRingsBack;
  };
  /**
   * The alarms of these cards in every record they are in: a card of a series stands for the whole of it, with the days kept apart.
   * One alarm chosen on two of its days is one. A day that is over keeps what it had.
   */
  const everyDay = async (cards: AlarmRef[]) => {
    const groups: AlarmRef[][] = [];
    const earliest = dayKey(DateTime.local().minus({ days: 2 }));
    for (const card of cards) {
      const own = (group: AlarmRef[]) => group.some(ref => sourceOf(ref) === sourceOf(card));
      if (groups.some(own)) continue;
      const series = card.entry.kind === 'alarm' ? [] : (await db.loadSeries(card.entry.icalParentId ?? card.entry.id))
        .filter(entry => entry.id === card.entry.id || repeats(entry) || entry.endDay >= earliest);
      groups.push(seriesAlarms(series.flatMap(entry => entryAlerts(entry, calendars.find(({ id }) => id === entry.calendarId)).alarm
        ? eventAlarms(entry).map(alarm => ({ entry, alarm })) : [])).find(own) ?? [card]);
    }
    return groups;
  };
  /** Changes these alarms, on every day of their series, and gives the way back, exactly to how they were. */
  const changeAlarms = async (cards: AlarmRef[], change: (entry: Entry, alarm: EventAlarm) => Entry | undefined, turns: 'on' | 'off') => {
    const groups = await everyDay(cards);
    const refs = groups.flat();
    const apply = (entry: Entry, { alarm }: AlarmRef) => change(entry, alarm);
    let edits: db.EntryEdit[] = [];
    const shown = [...new Map(refs.map(({ entry }) => [entry.id, entry])).values()];
    const bringRingsBack = await editingRings(shown.map(before => ({ before, after: applied(before, refs, apply) })),
      (wake, along) => write(async () => { edits = await save(refs, apply, along); await wake(); }), { on: [], off: [], [turns]: refs.map(sourceOf), whole: true });
    const changed = refs.flatMap(({ alarm, entry }) => {
      const after = edits.find(edit => edit.before.id === entry.id)?.after;
      const now = after && eventAlarms(after).find(({ id }) => id === alarm.id);
      return now ? [{ entry: after, alarm: now }] : [];
    });
    return { groups, changed, undo: () => bringRingsBack(along => write(() => db.undoEntries(edits, along))) };
  };

  /** The records that `changed`, by the alarm they are of. */
  const ofEach = (groups: AlarmRef[][], changed: AlarmRef[]) => groups.map(group => changed.filter(ref => group.some(item => sourceOf(item) === sourceOf(ref))));

  /** The alarm of a ring in Android, as "Não perturbe" knows it. One the app has not saved yet, from a notification's button, is standalone. */
  const scopeOf = async (source: string): Promise<QuietScope> => {
    const { entryId } = alarmOfSource(source);
    const entry = ofPanel(source) ? undefined : (await db.loadSeries(entryId)).find(({ id }) => id === entryId);
    return { entry: entry ?? { kind: 'alarm', calendarId: null }, ...ofPanel(source) && { panel: { kind: panelKind(source) } } };
  };
  /** When these rings, now for `at`, are heard, if "Não perturbe" keeps them. */
  const silentAt = async (sources: string[], at: number) => {
    if (!device.alarms?.quiet?.()) return '';
    const label = silentLabel((await Promise.all(sources.map(scopeOf))).map(of => ({ of, at })));
    return label ? ` · ${label}` : '';
  };

  /** The notice of rings that now wait for `at`. `stayed`: the chosen ones that could not change. */
  const changedTo = async (verb: 'deslocado' | 'reativado', at: number, sources: string[], stayed: number, back: () => Promise<boolean>, what = `${verb[0].toUpperCase()}${verb.slice(1)}`) => {
    queueChanged();
    const count = sources.length;
    const text = `${count === 1 && !stayed ? what : plural(count, `despertador ${verb}`, `despertadores ${verb}s`)} para ${ringTime(at)}${await silentAt(sources, at)}`;
    notify({ text: stayed ? `${text} · ${plural(stayed, 'não pôde mudar', 'não puderam mudar')}` : text, undo: async () => {
      const undone = await back();
      queueChanged();
      if (!undone) throw new Error('O horário anterior já passou.');
    } });
  };

  return {
    /** Skips the next ring of each alarm, kept, postponed or snoozed ones included. `left`: the chosen ones that were off. */
    async dismiss(cards: AlarmCardState[], left = 0) {
      let silent: Ring[] = [];
      let edits: db.EntryEdit[] = [];
      const skips = cards.some(comesFromAgenda);
      const job = () => (skips ? silenceAlong : silence)(cards.map(ring), async (rings, along?: AskedOrder[]) => {
        silent = rings;
        // One that already rings keeps its day: without it, its snooze would end.
        const upcoming = cards.filter(card => comesFromAgenda(card) && rings.some(sameRing(ring(card))));
        // Each card skips its own day: in "Só próximos" two rings of one alarm can be chosen together.
        if (upcoming.length) edits = await save(upcoming, (entry, { alarm, nextDay }) => dismissNextRing(entry, alarm, nextDay!), along);
        else if (along?.length) await db.applyEdits([], along);
      });
      await (skips ? write(job) : job());
      queueChanged();
      const ringing = cards.length - silent.length;
      if (!silent.length) { notify({ text: ringing === 1 ? 'Já está tocando' : 'Já estão tocando' }); return; }
      const text = cards.length === 1 && !left ? `Toque das ${ringTime(silent[0].at)} dispensado`
        : plural(silent.length, 'despertador dispensado', 'despertadores dispensados');
      notify({ text: [text, ringing && plural(ringing, 'já está tocando', 'já estão tocando'), left && plural(left, 'já estava desligado', 'já estavam desligados')]
        .filter(Boolean).join(' · '), undo: undo(edits, silent) });
    },
    async stopSnooze(card: AlarmCardState) {
      const silent = await silence([ring(card)], async rings => rings);
      notify(silent.length ? { text: 'Soneca desativada', undo: undo([], silent) } : { text: 'Já está tocando' });
    },
    /** Takes the rings to another time, earlier or later, all to the same one. */
    async move(moves: RingMove[]) {
      const moved: (RingMove & { was?: number })[] = [];
      for (const move of moves) {
        const was = messageDue(move.source);
        try { if (await moveRing(move.source, move.at, move.to, move.due)) moved.push({ ...move, was }); } catch { /* Counted with the ones that stayed. */ }
      }
      if (!moved.length) throw new Error('Nenhum despertador deslocado.');
      await changedTo('deslocado', moved[0].to, moved.map(({ source }) => source), moves.length - moved.length, async () => {
        let undone = true;
        for (const { source, at, to, was } of moved) {
          // Only this ring goes back, to the time it had: a moved one returns to its own time and stops waiting, while other
          // snoozes or moved rings of the same alarm stay. Once that time passed it keeps the new one, never lost.
          if (!(at > Date.now() && await moveRing(source, to, at, was))) undone = false;
        }
        return undone;
      }, moved.length === 1 && ofRoutine(moved[0].source) ? messageDue(moved[0].source) === moved[0].to ? 'Despertador e mensagem foram' : 'Só o despertador foi' : undefined);
    },
    /** Rings once more, today at `at`, alarms whose time already passed today. Nothing changes in the agenda. */
    async ringAgain(passed: AlarmRef[], at: number) {
      const again: string[] = [];
      for (const { entry, alarm } of passed) {
        const job = passedAlarmJob(entry, alarm, DateTime.local());
        try { if (job && await ringAgainToday(job, at)) again.push(alarmSource(entry, alarm)); } catch { /* Counted with the ones that stayed. */ }
      }
      if (!again.length) throw new Error('Nenhum despertador reativado.');
      await changedTo('reativado', at, again, passed.length - again.length, async () => {
        let undone = true;
        for (const source of again) if (!await device.alarms?.cancelSnooze(source)) undone = false;
        return undone;
      });
    },
    async setActive(cards: AlarmCardState[], active: boolean) {
      const { groups, changed, undo } = await changeAlarms(cards, (entry, alarm) => setAlarmActive(entry, alarm, active), active ? 'on' : 'off');
      notify({ text: groups.length > 1 ? active ? changedNotice(`${groups.length} despertadores ativados`, ofEach(groups, changed)) : `${groups.length} despertadores desativados`
        : active ? activationNotice(changed) : `Despertador das ${cards[0].time} desativado`, undo });
    },
    /** Takes one moved ring, waiting at `at`, back to the alarm's own time `own`; other waiting rings of the alarm stay. */
    async undoMove(source: string, at: number, own: number) {
      const was = messageDue(source);
      if (!await moveRing(source, at, own, ofRoutine(source) ? own : undefined)) throw new Error('O horário normal já passou.');
      queueChanged();
      notify({ text: `Voltou para ${ringTime(own)}${await silentAt([source], own)}`, undo: async () => {
        const undone = await moveRing(source, own, at, was);
        queueChanged();
        if (!undone) throw new Error('O horário deslocado já passou.');
      } });
    },
    /** Changes a setting of these alarms, which are then on: the notice counts the ones that were not going to ring. */
    async edit(cards: AlarmRef[], change: (entry: Entry, alarm: EventAlarm) => Entry) {
      const held = device.alarms?.heldRings() ?? [];
      const { groups, changed, undo } = await changeAlarms(cards, (entry, alarm) => onItsRing(entry, change(entry, alarm), held), 'on');
      const rings = ({ entry, alarm }: AlarmRef) => willRing(entry, alarm);
      const ringing = new Set(changed.filter(rings).map(sourceOf));
      // A pause chosen in this very change keeps it silent.
      const on = groups.filter(group => !group.some(rings) && group.some(ref => ringing.has(sourceOf(ref)))).length;
      notify({ text: changedNotice(groups.length === 1 ? `Despertador alterado${on ? ' e ligado' : ''}`
        : [`${groups.length} despertadores alterados`, on && plural(on, 'foi ligado', 'foram ligados')].filter(Boolean).join(' · '), ofEach(groups, changed.filter(rings))), undo });
    },
    editingRings,
    settlingRings,
    async remove(cards: AlarmRef[]) {
      const { groups, undo } = await changeAlarms(cards, (entry, alarm) => {
        if (entry.kind === 'alarm') return;
        const remaining = withoutEventAlarm(entry, alarm.id, calendars.find(({ id }) => id === entry.calendarId));
        if (!remaining) throw new Error('O despertador já foi removido.');
        return { ...entry, ...remaining };
      }, 'off');
      notify({ text: groups.length === 1 ? 'Despertador excluído' : `${groups.length} despertadores excluídos`, undo });
    },
  };
}
export type AlarmActions = ReturnType<typeof alarmActions>;
