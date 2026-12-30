import { DateTime } from 'luxon';
import { device } from '../device';
import { type Entry, nextAlarmFiring, noAgenda } from '../model';
import { relativeDay, waitLabel } from './alarmLabels';
import { type AlarmCardState, firstRing, type KeptAlarm } from './alarmList';
import type { AlarmRef } from './alarmSeries';
import { ringLabel } from './move';
import type { PanelKind } from './panelAlarms';
import type { KeptRing, PhoneAlarms, Quiet } from './phoneAlarms';

/** "Não perturbe" while it is on, with what it keeps. */
export type QuietNow = Quiet & { kept: (KeptRing & KeptAlarm)[] };

const minute = 60_000;
/** The longest time: from a whole day on, it is until the user turns it off. */
export const longestQuiet = 24 * 60 - 1;
export const panelKinds: { kind: PanelKind; label: string }[] = [
  { kind: 'aprovar', label: 'Mensagens para aprovar' }, { kind: 'pagamento', label: 'Pagamentos' }, { kind: 'lista', label: 'Lista de preços' },
];

/** As Android has it now, or null while it is off. */
export function readQuiet(native: Pick<PhoneAlarms, 'quiet' | 'heldRings'> | null): QuietNow | null {
  try {
    const quiet = native?.quiet?.();
    if (!quiet) return null;
    const held = quiet.kept.length ? native!.heldRings() : [];
    return { ...quiet, kept: quiet.kept.map(ring => ({ ...ring, original: held.find(({ source, at }) => source === ring.source && at === ring.at)?.original ?? ring.at })) };
  } catch { return null; }
}

/** What tells whether it is for an alarm: a card, a record with its alarm, or only its kind. */
export type QuietScope = { entry: Pick<Entry, 'kind' | 'calendarId'>; panel?: { kind: PanelKind } };
/** Whether it silences this alarm at `at`, as `silenced` in AlarmTurns.kt: what is due at the very minute it ends rings. */
export function silences({ standalone, agendas, except, domo, until }: Quiet, { entry, panel }: QuietScope, at: number) {
  const marked = panel ? domo.includes(panel.kind) : entry.kind === 'alarm' ? standalone : agendas && !except.includes(entry.calendarId ?? noAgenda);
  return marked && (!until || at < until);
}

/** When it ends, on a whole minute: what the user reads is what happens. */
export const quietEnd = (now: number, minutes: number) => Math.floor((now + minutes * minute) / minute) * minute;

/** The next moment one of these alarms is heard, the end that rings what was kept included; `never` while all wait for the user to turn it off. */
export function nextSound(cards: AlarmCardState[], quiet: QuietNow | null | undefined, isOn: (card: AlarmCardState) => boolean = card => card.active) {
  const times = cards.filter(isOn).map(firstRing).filter(at => at !== undefined);
  if (!quiet) return times.length ? Math.min(...times) : undefined;
  const sounds = cards.flatMap(card => {
    const at = isOn(card) ? firstRing(card) : undefined;
    return at === undefined || silences(quiet, card, at) ? [] : [at];
  });
  const waits = quiet.kept.length > 0 || sounds.length < times.length;
  if (waits && quiet.until) sounds.push(quiet.until);
  return sounds.length ? Math.min(...sounds) : waits ? 'never' as const : undefined;
}

/** What is marked to go silent before the end, each alarm once, with the first to be due. Says nothing of an end that is not set and silences nothing yet. */
export function silencedLabel(cards: AlarmCardState[], quiet: Quiet, now: DateTime) {
  const due = cards.flatMap(card => {
    const at = card.active ? firstRing(card) : undefined;
    return at !== undefined && at > +now && silences(quiet, card, at) ? [{ at, title: card.title }] : [];
  }).sort((a, b) => a.at - b.at);
  // What a guest may still send has no time to show.
  if (!due.length) return !quiet.until ? undefined : quiet.domo.some(kind => kind !== 'lista') ? 'Até lá: só o que chegar da esteira' : 'Até lá: nada para silenciar';
  const [{ at, title }] = due;
  const first = `${title.length > 40 ? `${title.slice(0, 39).trimEnd()}…` : title}, ${relativeDay(DateTime.fromMillis(at).setZone(now.zone), now) === 'Hoje' ? 'às ' : ''}${ringLabel(at, now)}`;
  return quiet.until ? `Até lá: ${first}${due.length > 1 ? `, e mais ${due.length - 1}` : ''}` : `O primeiro: ${first}`;
}

/** "até 18:30", "até amanhã às 07:00", or nothing without an end. */
const untilLabel = (until: number, now: DateTime) => until ? `até ${ringLabel(until, now)}` : '';
const words = (...parts: string[]) => parts.filter(Boolean).join(' ');
/** `where`: said on another device. */
export const quietOnLabel = (until: number, now: DateTime, where = '') => words('Não perturbe ligado', where, untilLabel(until, now));
export const quietTitle = (until: number, now: DateTime) => until ? `Não perturbe ${untilLabel(until, now)}` : 'Não perturbe ligado';
/** On the strip over the pages. */
export function quietStrip({ until, kept }: QuietNow, now: DateTime, where = '') {
  const title = where ? quietOnLabel(until, now, where) : quietTitle(until, now);
  return kept.length ? `${title} · ${kept.length} ${kept.length === 1 ? 'guardado' : 'guardados'}` : title;
}
/** Before it is on, in the user's own words. */
export const endLabel = (until: number, now: DateTime) => untilLabel(until, now) || 'até eu desligar';

/** "às 14:00", "ontem às 14:00", "segunda-feira às 14:00" or "sex., 18/12 às 14:00". */
export function wasDueLabel(at: number, now: DateTime) {
  const due = DateTime.fromMillis(at).setZone(now.zone).setLocale('pt-BR');
  const days = Math.round(now.startOf('day').diff(due.startOf('day'), 'days').days);
  const day = days <= 0 ? '' : days === 1 ? 'ontem' : due.toFormat(days < 7 ? 'cccc' : 'ccc, dd/MM');
  return words(day, 'às', due.toFormat('HH:mm'));
}

/** "em Não perturbe até 18:30" for these rings to come, or "2 em Não perturbe até 18:30" when only some fall in the silence. */
export function silentLabel(rings: { of: QuietScope; at: number }[], now: DateTime = DateTime.local(), quiet: Quiet | null = readQuiet(device.alarms)) {
  const silent = quiet ? rings.filter(ring => silences(quiet, ring.of, ring.at)).length : 0;
  return silent ? words(silent < rings.length ? String(silent) : '', 'em Não perturbe', untilLabel(quiet!.until, now) || 'até você desligar') : undefined;
}
/** The first of these alarms to ring, as if they were on. */
const firstOf = (alarms: AlarmRef[], now: DateTime) =>
  alarms.flatMap(ref => { const at = nextAlarmFiring(ref.entry, now, ref.alarm)?.at; return at === undefined ? [] : [{ of: ref, at }]; }).sort((a, b) => a.at - b.at)[0];
/** `done` for these alarms, all on, each with its records, and which of them will not be heard at their next ring. */
export function changedNotice(done: string, alarms: AlarmRef[][], now: DateTime = DateTime.local(), quiet = readQuiet(device.alarms)) {
  const label = quiet && silentLabel(alarms.map(refs => firstOf(refs, now)).filter(ring => !!ring), now, quiet);
  return label ? `${done} · ${label}` : done;
}
/** When an alarm just saved or switched on rings: that it falls in the silence, or what `ahead` says of it. */
const notice = (done: string, alarms: AlarmRef[], now: DateTime, quiet: Quiet | null, ahead: (wait: string) => string) => {
  const next = firstOf(alarms, now);
  return next ? `${done} · ${silentLabel([next], now, quiet) ?? ahead(waitLabel(Math.ceil((next.at - +now) / minute)))}` : done;
};
/** The short notice shown after switching an alarm on. */
export const activationNotice = (alarms: AlarmRef[], now: DateTime = DateTime.local(), quiet = readQuiet(device.alarms)) =>
  notice('Despertador ativado', alarms, now, quiet, wait => `toca ${wait}`);
/** And after a new one is saved. */
export const savedNotice = (alarm: AlarmRef, now: DateTime = DateTime.local(), quiet = readQuiet(device.alarms)) =>
  notice('Alarme salvo', [alarm], now, quiet, wait => `Próximo disparo ${wait}`);

/** What the window starts from: `except`, the agendas left out, so that a new one starts in silence. */
export type QuietChoice = { standalone: boolean; except: string[]; domo: PanelKind[]; minutes: number };
const allKinds = panelKinds.map(({ kind }) => kind);
const firstChoice: QuietChoice = { standalone: true, except: [], domo: allKinds, minutes: 60 };

/** What the choice marks among what the window offers: these agendas and, with an address saved, the alarms of the panel. */
export function chosenQuiet({ standalone, except, domo }: QuietChoice, offered: string[], panel: boolean, until: number): Quiet {
  const out = offered.filter(id => except.includes(id));
  const agendas = offered.length ? out.length < offered.length : standalone;
  // What the window does not offer goes with the rest, so that everything marked is everything.
  return { standalone, agendas, except: out, domo: panel ? domo : standalone && agendas && !out.length ? allKinds : [], until };
}
/** Whether the window offers "Sem agenda". One left out before is there also while the alarms are read: it must not go silent unseen. */
export const offersNoAgenda = ({ except }: QuietChoice, entries: Entry[] | undefined) =>
  entries ? entries.some(entry => entry.kind !== 'alarm' && entry.calendarId === null) : except.includes(noAgenda);
export const nothingMarked = ({ standalone, agendas, domo }: Quiet) => !standalone && !agendas && !domo.length;
/** The other way: the choice that is on. */
export const choiceOf = ({ standalone, agendas, except, domo }: Quiet, offered: string[], minutes: number): QuietChoice =>
  ({ standalone, except: agendas ? except : [...offered, noAgenda], domo, minutes });

/** "Tudo" or what is marked: "Avulsos e algumas agendas". */
export function markedLabel(quiet: Quiet) {
  const { standalone, agendas, except, domo } = quiet;
  if (nothingMarked(quiet)) return 'Nada';
  if (standalone && agendas && !except.length && domo.length === allKinds.length) return 'Tudo';
  const marked = [standalone && 'avulsos', agendas && (except.length ? 'algumas agendas' : 'agendas'), domo.length && (domo.length < allKinds.length ? 'parte da esteira' : 'esteira')].filter(part => !!part) as string[];
  const text = [marked.slice(0, -1).join(', '), marked.at(-1)].filter(Boolean).join(' e ');
  return text[0].toUpperCase() + text.slice(1);
}

const key = 'life.alarms.quiet.v1';
/** The last choice made on this phone. "Até eu desligar" is not part of it: it is the easiest way to miss the morning alarm unnoticed. */
export async function readQuietChoice(): Promise<QuietChoice> {
  try {
    const saved = JSON.parse(await device.choices.read(key) ?? '{}') as Partial<QuietChoice>;
    const minutes = Math.round(Number(saved.minutes));
    return {
      standalone: saved.standalone ?? firstChoice.standalone, except: saved.except ?? firstChoice.except,
      domo: allKinds.filter(kind => (saved.domo ?? firstChoice.domo).includes(kind)), minutes: minutes >= 1 && minutes <= longestQuiet ? minutes : firstChoice.minutes,
    };
  } catch { return firstChoice; }
}
export const saveQuietChoice = (choice: QuietChoice) => device.choices.save(key, JSON.stringify(choice));
