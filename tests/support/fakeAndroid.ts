import type { AlarmPauseWindow, AlertJob } from '../../core/model';
import type { Snooze } from '../../core/alarms/alarmList';
import type { Dismissal } from '../../core/alarms/dismissals';
import type { AlarmSpot, AlarmStatus, PhoneAlarms, Quiet } from '../../core/alarms/phoneAlarms';
import { latestRing } from '../../core/protocol/alarmOrders';

/** The rules of `AlarmTurns.kt` that the alarms of a test need: what waits, what was moved, what was turned off and what rings when. */
type Job = AlertJob & { snoozed?: boolean; postponedFrom?: number; originalAt?: number; signature?: string; again?: boolean; zone?: string;
  /** In the queue apart from its time, as one "Não perturbe" keeps or let go. */
  awaiting?: boolean; kept?: boolean };
type Handled = AlarmSpot & { id: string; dispensed?: boolean };
type Off = AlarmSpot & { original: number; dismissedAt: number; how: string; ring?: Job };
const minute = 60_000;
/** `DISMISSAL_KEEP` in AlarmTurns.kt. */
const dismissalKeep = 12 * 60 * minute;
const own = (job: Job) => job.postponedFrom ?? job.originalAt ?? job.at;
const spot = (source: string, at: number) => (item: AlarmSpot) => item.source === source && item.at === at;

export function fakeAndroid() {
  let jobs: Job[] = [];
  let handled: Handled[] = [];
  let off: Off[] = [];
  let signatures: Record<string, string> = {};
  let pauses: Record<string, AlarmPauseWindow> = {};
  let quiet: Quiet | null = null;
  /** What rang and when. */
  const rang: (AlarmSpot & { own: number })[] = [];
  const now = () => Date.now();
  const paused = (source: string, at: number) => { const pause = pauses[source]; return !!pause && at >= (pause.startAt ?? -Infinity) && at < (pause.endBefore ?? Infinity); };
  const alarmsOnly = () => jobs.filter(job => job.mode === 'alarm');
  const ringOf = (job: Job): Snooze => ({ source: job.source, at: job.at, original: own(job), ...(job.postponedFrom === undefined ? {} : { postponedFrom: job.postponedFrom }), ...(job.again ? { again: true } : {}), ...(job.zone ? { zone: job.zone } : {}) });
  const held = () => alarmsOnly().filter(job => job.awaiting || job.snoozed || job.at <= now());
  const waits = () => alarmsOnly().filter(job => job.snoozed && !job.awaiting);
  const chooses = (job: Job) => !!quiet && (job.agenda === undefined ? quiet.standalone : quiet.agendas && !quiet.except.includes(job.agenda));
  const kept = () => alarmsOnly().filter(job => job.kept).sort((a, b) => a.at - b.at || own(a) - own(b));
  /** `followQuiet` in AlarmTurns.kt, which Android does with every change and when something in silence is due. */
  function followQuiet() {
    if (quiet?.until && quiet.until <= now()) quiet = null;
    for (const job of alarmsOnly()) if (!job.kept && chooses(job) && (job.awaiting || job.at <= now() && !(quiet!.until && job.at >= quiet!.until))) job.awaiting = job.kept = true;
    for (const job of kept()) if (!chooses(job)) job.kept = false;
    const older = kept().filter((job, index, all) => all.slice(index + 1).some(item => item.source === job.source));
    jobs = jobs.filter(job => !older.includes(job));
    handled.push(...older.map(({ id, source, at }) => ({ id, source, at })));
  }
  function turnOff(job: Job, how: string, undoable: boolean) {
    off = off.filter(item => item.dismissedAt >= now() - dismissalKeep);
    off.push({ source: job.source, at: job.at, original: own(job), dismissedAt: now(), how, ...(undoable ? { ring: job } : {}) });
  }
  function backToOwnTime(moved: Job[]) {
    const back = moved.filter(job => job.postponedFrom !== undefined && job.postponedFrom > now()).map(({ snoozed: _snoozed, postponedFrom, signature: _signature, ...job }): Job => ({ ...job, id: job.id.split(':snooze:')[0], at: postponedFrom! }));
    handled = handled.filter(item => !item.dispensed || !back.some(job => job.id === item.id && job.at === item.at));
    jobs = [...jobs.filter(job => !moved.includes(job)), ...back];
  }

  const native = {
    async replacePlan(plan: string, signed: string, silent: string, generatedAt: number, _replenishAt: number, verdictsText: string) {
      const incoming = JSON.parse(plan) as Job[];
      const next = JSON.parse(signed) as Record<string, string>;
      const nextPauses = JSON.parse(silent) as typeof pauses;
      const verdicts = JSON.parse(verdictsText) as Record<string, AlertJob | 'finished' | false>;
      const verdictOf = (job: Job) => verdicts[`${job.source}@${own(job)}`];
      const finished = (job: Job) => verdictOf(job) === 'finished';
      const names = new Map<Job | Handled | Off, string>();
      for (const job of jobs) if (job.kept || job.snoozed && !job.awaiting) names.set(job, `${job.source}@${own(job)}`);
      for (const item of handled) if (item.dispensed) names.set(item, `${item.source}@${item.at}`);
      for (const item of off) names.set(item, `${item.source}@${item.original}`);
      const apart = new Set<string>();
      for (const [item, name] of names) {
        const ring = verdicts[name];
        if (!ring || ring === 'finished') continue;
        apart.add(`${ring.source}@${name.slice(name.lastIndexOf('@') + 1)}`);
        if ('mode' in item && item.mode) { item.id = [ring.id, ...item.id.split(':snooze:').slice(1)].join(':snooze:'); item.source = ring.source; item.signature = next[ring.source]; }
        else { if ('id' in item) item.id = ring.id; item.source = ring.source; }
      }
      const stays = (job: Job) => job.source in next && !finished(job)
        && (apart.has(`${job.source}@${own(job)}`) || typeof verdictOf(job) === 'object' || verdictOf(job) !== false && (!(job.signature ?? signatures[job.source]) || (job.signature ?? signatures[job.source]) === next[job.source]));
      handled = handled.filter(item => item.dispensed ? item.at > generatedAt : true);
      const stay = jobs.filter(job => job.mode === 'alarm' && stays(job) && !((from => !!from && job.at >= (from.startAt ?? -Infinity) && job.at < (from.endBefore ?? Infinity))(nextPauses[job.source])) && (job.awaiting || job.snoozed || job.at <= generatedAt));
      for (const job of jobs) if (finished(job) && own(job) <= generatedAt) turnOff(job, 'finished', true);
      for (const job of stay) job.signature = next[job.source];
      // Of what the user sets in an alarm, only its agenda matters here.
      for (const { source, mode, agenda } of [...Object.values(verdicts).filter(ring => typeof ring === 'object'), ...incoming])
        for (const job of stay) if (mode === 'alarm' && job.source === source) job.agenda = agenda;
      const undone = jobs.filter(job => job.postponedFrom !== undefined && !stay.includes(job));
      handled = handled.filter(item => !item.dispensed || !undone.some(job => job.source === item.source && job.postponedFrom === item.at));
      jobs = [...stay, ...incoming.filter(job => !handled.some(item => item.id === job.id && item.at === job.at))];
      signatures = next;
      pauses = nextPauses;
      return {} as AlarmStatus;
    },
    // One that is due is no longer waiting: it is about to ring.
    snoozes: () => waits().filter(job => job.at > now()).map(ringOf).sort((a, b) => a.at - b.at),
    heldRings: () => held().map(ringOf),
    dispensed: () => handled.filter(item => item.dispensed && item.at > now()).map(({ source, at }) => ({ source, at })),
    dismissals: (): Dismissal[] => off.map(({ ring: _ring, ...item }) => item).sort((a, b) => b.dismissedAt - a.dismissedAt),
    reactivated: () => [...new Set(jobs.filter(job => job.again).map(job => job.source))],
    async moveAlarm(source: string, at: number, to: number) {
      const job = alarmsOnly().find(item => !item.awaiting && spot(source, at)(item));
      if (!job || to === at || to <= now() || paused(source, to)) return false;
      if (job.snoozed) { if (job.postponedFrom === to) backToOwnTime([job]); else job.at = to; return true; }
      handled.push({ id: job.id, source, at, dispensed: true });
      jobs = [...jobs.filter(item => item !== job), { ...job, id: `${job.id}:snooze:${now()}`, at: to, snoozed: true, postponedFrom: at, signature: signatures[source] }];
      return true;
    },
    async ringAgain(text: string, at: number) {
      const job = JSON.parse(text) as Job;
      if (at <= now() || paused(job.source, at) || alarmsOnly().some(item => item.source === job.source && (item.awaiting || item.snoozed))) return false;
      signatures[job.source] ??= '';
      jobs.push({ ...job, id: `${job.id}:snooze:${now()}`, at, snoozed: true, postponedFrom: job.at, again: true });
      return true;
    },
    async dismissAlarm(source: string, at: number) {
      const job = alarmsOnly().find(spot(source, at));
      if (!job) return false;
      jobs = jobs.filter(item => item !== job);
      turnOff(job, job.snoozed && job.postponedFrom === undefined ? 'snooze' : 'upcoming', true);
      return true;
    },
    async undoDismissal(source: string, at: number) {
      const record = off.findLast(item => item.ring && spot(source, at)(item.ring));
      if (!record) return false;
      off = off.filter(item => item !== record);
      if ((record.ring!.awaiting ? record.dismissedAt : at) < now() - latestRing || jobs.some(job => job.id === record.ring!.id && job.at === record.ring!.at)) return false;
      jobs.push(record.ring!);
      return true;
    },
    async cancelSnooze(source: string) {
      const cancelled = waits().filter(job => job.source === source);
      backToOwnTime(cancelled);
      return cancelled.length > 0;
    },
    async restoreDispensed(source: string) { handled = handled.filter(item => !item.dispensed || item.source !== source || item.at <= now()); },
    async dispenseAgain(source: string, at: number) {
      const job = alarmsOnly().find(item => !item.snoozed && spot(source, at)(item) && at > now());
      if (!job) return false;
      jobs = jobs.filter(item => item !== job);
      handled.push({ id: job.id, source, at, dispensed: true });
      return true;
    },
    quiet: () => quiet && { ...quiet, kept: kept().map(({ source, title, at }) => ({ source, title, at })) },
    async setQuiet(text: string) {
      const next = JSON.parse(text) as Quiet;
      if (!next.standalone && !next.agendas && !next.domo.length || next.until && next.until <= now()) return false;
      quiet = next;
      return true;
    },
    async endQuiet() { quiet = null; },
    heldMark: () => JSON.stringify([held().map(ringOf), handled.filter(item => item.dispensed), off.map(({ source, at, dismissedAt }) => [source, at, dismissedAt]), ...quiet ? [quiet, kept().map(ringOf)] : []]),
    quickAlarms: () => [], eventNotices: async () => [],
  } satisfies Partial<PhoneAlarms>;
  const following = Object.fromEntries(Object.entries(native).map(([name, does]) => [name, (...args: never[]) => {
    followQuiet();
    // All of them do it before the first wait.
    try { return (does as (...given: never[]) => unknown)(...args); } finally { followQuiet(); }
  }]));

  return {
    native: following as unknown as PhoneAlarms, rang,
    /** The rings to come, by the time they ring, up to a day. */
    ahead: (until: number) => alarmsOnly().filter(job => job.at > now() && job.at < until).map(job => `${job.source} ${new Date(job.at).toISOString()}${job.snoozed ? ` de ${new Date(own(job)).toISOString()}` : ''}`).sort(),
    /** "Dispensar" on the notice of an alarm still to come, with the Life closed: `dismissPending` in AlarmTurns.kt. */
    dismissNotice(source: string, at: number) {
      const job = alarmsOnly().find(item => !item.snoozed && spot(source, at)(item))!;
      jobs = jobs.filter(item => item !== job);
      turnOff(job, 'upcoming', false);
      handled.push({ id: job.id, source, at, dispensed: true });
    },
    /** What is due rings, and the user turns it off, or snoozes it for these minutes. */
    ring(snooze?: number) {
      followQuiet();
      const due = alarmsOnly().filter(item => !item.kept && (item.awaiting || item.at <= now()));
      // The one that rings brings the snoozes due within the app's default snooze, as `collect` in AlarmTurns.kt.
      const reach = Math.max(...due.filter(job => !job.awaiting).map(job => job.groupSnooze ?? 10));
      const near = due.length ? waits().filter(job => job.postponedFrom === undefined && !due.includes(job) && !chooses(job) && job.at <= now() + reach * minute) : [];
      for (const job of [...due, ...near].sort((a, b) => a.at - b.at)) {
        rang.push({ source: job.source, at: now(), own: own(job) });
        jobs = jobs.filter(item => item !== job);
        handled.push({ id: job.id, source: job.source, at: job.at });
        if (!snooze) { turnOff(job, 'ring', false); continue; }
        const { postponedFrom: _postponed, awaiting: _awaiting, kept: _kept, ...rest } = job;
        jobs.push({ ...rest, id: `${job.id.split(':snooze:')[0]}:snooze:${now()}`, at: now() + snooze * minute, snoozed: true, originalAt: own(job), signature: signatures[job.source] });
      }
    },
  };
}
export type FakeAndroid = ReturnType<typeof fakeAndroid>;
