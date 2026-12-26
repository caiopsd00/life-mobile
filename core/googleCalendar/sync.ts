import { device } from '../device';
import * as db from '../storage';
import { errorMessage } from '../shared/text';
import { authorize, type Credential, queue, readCredential, writeCredential } from './access';
import { allowsGoogleMeet } from './meet';
import { calendarAccessRank, calendarCanEdit } from './rights';
import { createGoogleEvent, googleAgendaHas, listGoogleCalendars, listGoogleChanges, listGoogleEventColors, patchGoogleEvent } from './api';
import { confirmedOutOfOffice, isLifeCreation, isWorkspaceAccount } from './create';
import { dropStrandedOccurrences } from './eventActions';
import { onItsSide } from './itsSide';
import { GoogleCalendarHttpError, googleRefused, googleUnavailable } from './http';
import { forgetPeople } from './peopleSearch';
import { changedGoogleGroups, mergeGoogleEvents, projectGoogleCalendar, projectGoogleCalendarInBatches } from './projection';
import type { GoogleCalendar, GoogleEvent } from './types';
import { hasGoogleFields } from './update';

export type GoogleSyncResult = { changed: boolean; accounts: number; problems: number };
const noResult: GoogleSyncResult = { changed: false, accounts: 0, problems: 0 };

const listeners = new Set<(changed: boolean) => void>();
/** Calls back after each time the Life talked to the connected accounts, with whether something changed in it; returns how to stop. */
export function onGoogleSync(listener: (changed: boolean) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Until when each hold lasts. */
const holds = new Map<symbol, number>();
/** Longer than any "Desfazer" stays on screen: past it, what waits goes even if nobody let it go. */
const longestHold = 30_000;
/** Whether a sync went by without sending what waits. */
let keptBack = false;
/** Whether what waits stays here for now, because a change can still be undone. */
export const keepsBack = () => [...holds.values()].some(until => until > Date.now()) && (keptBack = true);
const freed = new Set<() => void>();
/** Calls back once nothing is kept back any more; returns how to stop. */
export function onLetGo(listener: () => void) {
  freed.add(listener);
  return () => void freed.delete(listener);
}
const free = () => { for (const listener of freed) listener(); };
/**
 * Keeps in the Life what waits to go to Google while a change just made can still be undone; gives how to let it go, which says
 * whether a sync has kept something back. The agendas keep being read meanwhile, and what waits is saved: if the app closes, the
 * next sync sends it.
 */
export function holdSending() {
  const hold = Symbol();
  holds.set(hold, Date.now() + longestHold);
  return () => {
    holds.delete(hold);
    if (holds.size) return false;
    const kept = keptBack;
    keptBack = false;
    free();
    return kept;
  };
}
/** Lets go of everything held; whether there was something. The next sync sends it. */
export function releaseSending() {
  const held = holds.size > 0;
  holds.clear();
  if (held) free();
  return held;
}
/** Takes back a change to a series once nothing is on its way to Google. */
export const undoSeriesChange = (...args: Parameters<typeof db.undoChanges>) => queue(() => db.undoChanges(...args));

let waiting: Promise<GoogleSyncResult> | undefined;
let automatic: Promise<GoogleSyncResult> | undefined;

/** Sends what the user has just saved. The calls made before it starts share one sync, which reads what waits only then. */
export const sendQueuedGoogleCreation = () => waiting ??= synchronize({}, () => { waiting = undefined; });

/** Reads what changed in Google and sends what waits in the Life. Calls made during a sync share it. */
export function syncGoogleCalendars() {
  if (!device.google) return Promise.resolve(noResult);
  automatic ??= (waiting ?? synchronize()).finally(() => { automatic = undefined; });
  return automatic;
}

/**
 * Makes sure an agenda was read before anything is compared with it. With an older copy just restored, what Google already has
 * would look missing and be created again.
 */
export async function requireAgendaRead(sourceId: string) {
  const read = async () => !!(await db.listGoogleSources()).find(source => source.id === sourceId)?.token;
  if (await read()) return;
  await syncGoogleCalendars();
  if (!await read()) throw new Error('Ainda não consegui ler esta agenda no Google, e o que já está lá poderia entrar de novo. Confira a internet e tente outra vez.');
}

export async function connectGoogle(email?: string) {
  const read = await queue(async () => {
    const credential = await authorize(google => email ? google.authorize(email, true) : google.connect());
    if (credential) await db.connectGoogleAccount(credential.email);
    return credential;
  });
  return read ? synchronize({ read }) : null;
}

/** An account the server uses cannot leave from here: its agendas would go on changing there. */
async function onlyUsedHere(email: string) {
  if (await db.accountUsedThere(email)) throw new Error('O servidor cuida de agendas desta conta. Passe essas agendas de volta para o celular antes.');
}
export const disconnectGoogle = (email: string) => queue(async () => {
  await onlyUsedHere(email);
  forgetPeople(email);
  await db.disconnectGoogleAccount(email);
});
export const stopGoogleCreation = (entryId: string) =>
  onItsSide(entryId, () => queue(() => db.cancelGoogleCreation(entryId)), 'stopGoogleCreation', entryId);

export async function setGoogleCreationPermission(email: string, enable: boolean) {
  const write = await queue(async () => {
    if (!enable) {
      await onlyUsedHere(email);
      await db.setGoogleWritePermission(email, false);
      return;
    }
    const credential = await authorize(google => google.authorizeCreate(email, true));
    if (!credential) return null;
    if (credential.email !== email) throw new Error('Autorize a mesma conta Google que está conectada ao Life.');
    await db.setGoogleWritePermission(email, true);
    return credential;
  });
  if (write === null) return null;
  return write ? { ...await synchronize({ write }), changed: true } : { changed: true, accounts: (await db.listGoogleAccounts()).length, problems: 0 };
}

/** An agenda as one of the accounts sees it. */
type Access = { calendar: GoogleCalendar; credential: Credential; rank: number };
type Account = Awaited<ReturnType<typeof db.listGoogleAccounts>>[number];
type Source = Awaited<ReturnType<typeof db.listGoogleSources>>[number];

/** What one sync has found out and done so far. */
type SyncRun = {
  accounts: Account[];
  /** Whether an agenda is of this side; `elsewhere`, the known ones that are of the other, and how to ask Google about each. */
  here: Awaited<ReturnType<typeof db.agendasKeptHere>>;
  elsewhere: Source[];
  others: Map<string, Credential>;
  /** Each agenda as the last sync left it. */
  previous: Map<string, Source>;
  /** The accounts whose list of agendas arrived; the agendas of the others keep their offline copy. */
  checked: Set<string>;
  /** The agendas whose changes arrived whole. */
  read: Set<string>;
  /** The account with the most access to each agenda, and the one that sends to it. */
  readers: Map<string, Access>;
  writers: Map<string, Access>;
  primaryAccounts: Map<string, string>;
  /** By account, what the user needs to know: why its agendas were not read, and what did not reach Google. */
  problems: Map<string, string>;
  unsent: Map<string, string>;
  changed: boolean;
  /** The agendas where a whole series with days changed or deleted on their own has just moved in Google. */
  moved: Set<string>;
  /** Google's event colors, read once and only if an event uses them. */
  colors: (credential: Credential) => ReturnType<typeof listGoogleEventColors>;
};

/**
 * How long an agenda has to be out of its account's list before its copy leaves the phone. Google can leave it out by mistake,
 * and the alarms and the status the user gave its events exist only in the Life.
 */
const goneAfter = 60 * 60_000;

/**
 * Each side goes through the agendas it keeps, one sync after the other; `begins` is called when its turn comes. The phone also waits
 * for what the server does with its own, but nothing of the phone's waits for that: the server can be away.
 */
async function synchronize(granted: Granted = {}, begins?: () => void): Promise<GoogleSyncResult> {
  const { own, others } = await queue(async () => {
    begins?.();
    const [here, all] = [await db.agendasKeptHere(), await db.listGoogleSources()];
    const sources = all.filter(({ id }) => here(id));
    const elsewhere = all.filter(({ id }) => !here(id));
    const others = device.server && (elsewhere.length || !here()) ? device.server.run<GoogleSyncResult>('sendQueuedGoogleCreation').catch(() => ({ ...noResult, problems: 1 })) : noResult;
    return { own: device.google && (sources.length || here()) ? await synchronizeHere({ here, elsewhere }, sources, granted) : noResult, others: { result: others } };
  });
  const theirs = await others.result;
  const result = { changed: own.changed || theirs.changed, accounts: Math.max(own.accounts, theirs.accounts), problems: own.problems + theirs.problems };
  if (result.accounts) for (const listener of listeners) listener(result.changed);
  return result;
}

/** The authorizations just given on screen are used as they are, without asking Android again. */
type Granted = { read?: Credential; write?: Credential };
async function synchronizeHere(kept: Pick<SyncRun, 'here' | 'elsewhere'>, sources: Source[], granted: Granted): Promise<GoogleSyncResult> {
  const accounts = await db.listGoogleAccounts();
  if (!accounts.length) return noResult;
  let colors: ReturnType<typeof listGoogleEventColors> | undefined;
  const run: SyncRun = { ...kept, accounts, previous: new Map(sources.map(source => [source.id, source])), checked: new Set(), others: new Map(), read: new Set(), readers: new Map(), writers: new Map(),
    primaryAccounts: new Map(), problems: new Map(), unsent: new Map(), changed: false, moved: new Set(),
    colors: credential => colors ??= listGoogleEventColors(credential.accessToken).catch(() => ({})) };

  for (const account of accounts) {
    try {
      await findAgendas(run, account, granted.read?.email === account.email ? granted.read : await readCredential(account.email));
    } catch (error) {
      run.problems.set(account.email, errorText(error));
    }
  }
  const unsettled = await settleMoves(run);
  for (const access of run.readers.values()) if (!unsettled.has(access.calendar.id)) await readAgenda(run, access);

  const writeCredentials = new Map(granted.write ? [[granted.write.email, granted.write]] : []);
  const everyAccount = run.checked.size === accounts.length;
  for (const [id, { calendar }] of run.readers) {
    const writer = run.writers.get(id);
    if (writer || everyAccount) {
      run.changed = await db.setGoogleWriteDestination(id, writer?.credential.email ?? null, !!writer && allowsGoogleMeet(writer.calendar)) || run.changed;
    }
    if (writer) await sendToAgenda(run, calendar, writer, writeCredentials);
  }
  for (const source of sources) {
    if (run.readers.has(source.id)) {
      if (source.missingSince) await db.noteGoogleSourceMissing(source.id, null);
    // An incomplete or offline account listing must not purge existing local copies.
    } else if (everyAccount && source.email && run.checked.has(source.email)) {
      if (!source.missingSince) await db.noteGoogleSourceMissing(source.id, Date.now());
      else if (Date.now() - source.missingSince >= goneAfter) {
        await db.retireGoogleSource(source);
        run.changed = true;
      }
    }
  }
  await confirmDecorationRemovals(run);
  for (const { email } of accounts) {
    await db.noteGoogleSync(email, { read: !run.problems.has(email), problem: run.problems.get(email) ?? run.unsent.get(email) ?? null });
  }
  return { changed: run.changed, accounts: accounts.length, problems: new Set([...run.problems.keys(), ...run.unsent.keys()]).size };
}

/** Lists an account's agendas and keeps, for each, the account with the most access to read it and the one that sends to it. */
async function findAgendas({ here, others, previous, checked, readers, writers, primaryAccounts }: SyncRun, account: Account, credential: Credential) {
  const { items } = await listGoogleCalendars(credential.accessToken);
  if (items.some(calendar => typeof calendar?.id !== 'string' || !calendar.id)) throw new Error('O Google não retornou a lista completa de agendas.');
  if (!items.some(calendar => calendarAccessRank(calendar.accessRole))) {
    throw new Error('O Google não retornou agendas acessíveis. A cópia no aparelho foi preservada.');
  }
  checked.add(account.email);
  for (const calendar of items) {
    const rank = calendarAccessRank(calendar.accessRole);
    if (!here(calendar.id) && calendarCanEdit(rank)) others.set(calendar.id, credential);
    if (!rank || !here(calendar.id)) continue;
    const access = { calendar, credential, rank };
    const known = previous.get(calendar.id);
    if (calendar.primary === true) primaryAccounts.set(calendar.id, credential.email);
    const reader = readers.get(calendar.id);
    if (!reader || rank > reader.rank || (rank === reader.rank && credential.email === known?.email)) readers.set(calendar.id, access);
    if (account.canCreate && calendarCanEdit(rank) && sendsBetter(access, writers.get(calendar.id), known?.writeEmail)) writers.set(calendar.id, access);
  }
}

const workspacePrimary = ({ calendar, credential }: Access) => calendar.primary === true && isWorkspaceAccount(credential.email);

/** The work account sends to its own primary agenda; otherwise, the one with the most access, and then the one already in use. */
function sendsBetter(access: Access, current: Access | undefined, inUse: string | null | undefined) {
  if (!current) return true;
  if (workspacePrimary(access) !== workspacePrimary(current)) return workspacePrimary(access);
  return access.rank > current.rank || (access.rank === current.rank && access.credential.email === inUse);
}

/**
 * Finds out where the events are whose move to another agenda had no answer. Reading their agendas before that would replace
 * them with new ones, without the user's settings; the ones still not known are returned.
 */
async function settleMoves(run: SyncRun) {
  const unsettled = new Set<string>();
  for (const move of await db.listGoogleMoves()) if (run.here(move.sourceId)) {
    const access = run.readers.get(move.destination);
    try {
      // An agenda that no account has any more cannot have it either, once that is sure.
      if (run.elsewhere.some(({ id }) => id === move.destination)) throw new Error();
      if (!access && (run.checked.size < run.accounts.length || run.previous.get(move.destination)?.email)) throw new Error();
      if (access && await googleAgendaHas(access.credential.accessToken, move.destination, move.eventId)) await db.finishGoogleMove(move);
      else await db.forgetGoogleMove(move.entryId);
      run.changed = true;
    } catch { unsettled.add(move.sourceId).add(move.destination); }
  }
  return unsettled;
}

/** Brings the changes of one agenda from Google. */
async function readAgenda(run: SyncRun, access: Access) {
  const { calendar, credential, rank } = access;
  const previous = run.previous.get(calendar.id);
  // Keep the last offline copy if a temporarily unavailable account had higher access.
  if (previous?.email && !run.checked.has(previous.email) && previous.rank > rank) return;
  try {
    const token = previous?.email === credential.email && previous.rank === rank ? previous.token : undefined;
    const delta = await listGoogleChanges(credential.accessToken, calendar.id, token);
    const primaryEmail = run.primaryAccounts.get(calendar.id) ??
      (previous?.primaryEmail && !run.checked.has(previous.primaryEmail) ? previous.primaryEmail : undefined);
    const defaults = calendar.defaultReminders ?? [];
    const source = { id: calendar.id, email: credential.email, rank, token: delta.nextSyncToken, defaults, ...(primaryEmail ? { primaryEmail } : {}) };
    const defaultsChanged = JSON.stringify(previous?.defaults ?? []) !== JSON.stringify(defaults);
    if (delta.full || delta.items.length || defaultsChanged) {
      await saveChanges(run, access, source, delta, defaultsChanged);
      run.changed = true;
      if (await noteLandedMoves(calendar.id, delta.items)) await readAgain(run, access);
    } else {
      await db.advanceGoogleSource(source);
      if (primaryEmail !== (previous?.primaryEmail ?? undefined)) run.changed = true;
    }
    run.read.add(calendar.id);
  } catch (error) {
    run.read.delete(calendar.id);
    // Even "not found": the account's list has just shown this agenda, and only that list tells when it is gone.
    run.problems.set(credential.email, errorText(error));
  }
}

/**
 * Asks Google whether the decorations that left the Life were deleted there. Without an answer it is left for the next sync, and
 * also while an agenda they may have been taken to was not read: a wrong "deleted" would have the user take money out of the
 * revenue. The agendas of the other side are not read here, and Google is asked whether each one has it.
 */
async function confirmDecorationRemovals({ elsewhere, others, accounts, checked, read, readers }: SyncRun) {
  if (checked.size < accounts.length || [...readers].some(([id, { rank }]) => calendarCanEdit(rank) && !read.has(id))) return;
  if (elsewhere.some(({ id, rank }) => calendarCanEdit(rank) && !others.has(id))) return;
  for (const { code, sourceId, eventId } of await db.listDecorationRemovals()) {
    const reader = readers.get(sourceId);
    if (!reader || !read.has(sourceId)) continue;
    const has = (agenda: string, credential: Credential) => googleAgendaHas(credential.accessToken, agenda, eventId).catch(() => undefined);
    let there = await has(sourceId, reader.credential);
    for (const [agenda, credential] of others) if (there === false) there = await has(agenda, credential);
    if (there !== undefined) await db.settleDecorationRemoval(code, !there);
  }
}

/** Reads an agenda once more, from where this same sync has just left it. */
async function readAgain(run: SyncRun, access: Access) {
  const { id } = access.calendar;
  const source = (await db.listGoogleSources()).find(item => item.id === id);
  if (source) run.previous.set(id, source);
  await readAgenda(run, access);
}

/**
 * A series whose move reached Google without an answer: it is there already, and until it is sent again the Life would hide the
 * days Google started over. Returns whether they have to be read.
 */
async function noteLandedMoves(calendarId: string, events: GoogleEvent[]) {
  let startedOver = false;
  for (const job of await db.listGooglePushJobs(calendarId)) {
    const event = events.find(({ id }) => id === job.eventId);
    if (!event?.recurrence?.length || !job.body.start || !hasGoogleFields(event, job.body)) continue;
    // With days left after its end, it goes again, and they are cleaned then.
    if ((await db.strandedGoogleExceptions(calendarId, event)).length) continue;
    startedOver = await db.completeGooglePush(calendarId, job, event) || startedOver;
  }
  return startedOver;
}

/** Projects the events that changed, with the rest of their series, and replaces them in the Life. */
async function saveChanges(run: SyncRun, { calendar, credential }: Access, source: Parameters<typeof db.saveGoogleSource>[0],
  delta: Awaited<ReturnType<typeof listGoogleChanges>>, defaultsChanged: boolean) {
  const { id } = calendar;
  const prior = delta.full ? [] : defaultsChanged ? await db.readGoogleEvents(id) : await db.readGoogleEventFamilies(id, delta.items);
  const events = mergeGoogleEvents(prior, delta.items);
  const groups = delta.full || defaultsChanged ? undefined : changedGoogleGroups(prior, events);
  const affected = groups?.after ?? events;
  const colors = affected.some(event => event.colorId) ? await run.colors(credential) : undefined;
  const links = await db.listGoogleCreationLinks(id);
  const projection = await projectGoogleCalendarInBatches(calendar, affected, links, colors, groups?.newById);
  const removedEntryIds = groups && (await projectGoogleCalendarInBatches(calendar, groups.before, links, undefined, groups.oldById)).entries.map(entry => entry.id);
  const retained = new Set(events.map(event => event.id));
  const original = new Set(prior);
  await db.saveGoogleSource(source, projection.calendar, {
    events: delta.full ? events : events.filter(event => !original.has(event)),
    entries: projection.entries, ...(removedEntryIds ? { removedEntryIds } : {}),
    removedEvents: delta.full ? undefined : prior.filter(event => !retained.has(event.id)).map(event => event.id),
  });
  if (projection.ignored > affected.filter(event => event.status === 'cancelled').length) {
    run.problems.set(credential.email, 'Alguns eventos do Google usam um formato que o Life ainda não exibe.');
  }
}

/** Sends to one agenda what the user created and changed in the Life. */
async function sendToAgenda(run: SyncRun, calendar: GoogleCalendar, writer: Access, credentials: Map<string, Credential>) {
  const { email } = writer.credential;
  if (!keepsBack()) await db.releaseLostOccurrences(calendar.id);
  const creations = await db.listGoogleCreateJobs(calendar.id);
  if (!keepsBack() && (creations.length || (await db.listGooglePushJobs(calendar.id)).length)) {
    try {
      const credential = credentials.get(email) ?? await writeCredential(email);
      credentials.set(email, credential);
      const reachable = await sendEach(creations.map(job => () => sendCreation(run, calendar, writer, credential.accessToken, job)));
      // Only now: a new event can have been changed on its way, and a split series ends once its new part is there.
      if (reachable) await sendChanges(run, calendar.id, credential);
    } catch (error) {
      run.unsent.set(email, creationError(error));
    }
  }
  // What Google refused only goes out after the user looks at it, so it is said for as long as it is there.
  const refused = await db.refusedByGoogle(calendar.id);
  if (refused && !run.unsent.has(email)) run.unsent.set(email, refusedText[refused]);
}

/** Sends the changes of an agenda; the ones about occurrences that Google draws from a changed series go after it. */
async function sendChanges(run: SyncRun, calendarId: string, credential: Credential) {
  const tried = new Set<string>();
  const waiting = new Set<string>();
  const send = async (job: PushJob) => {
    tried.add(job.entryId);
    // With its new time, Google would no longer know by that name the occurrences that did not go yet.
    if (job.after?.some(id => waiting.has(id))) return;
    const failure = await sendChange(run, calendarId, credential, job);
    if (failure && !pushError(failure).blocked) waiting.add(job.entryId);
    return failure;
  };
  for (let reachable = true; reachable;) {
    const jobs = (await db.listGooglePushJobs(calendarId)).filter(job => !tried.has(job.entryId));
    if (!jobs.length) break;
    reachable = await sendEach(jobs.map(job => () => send(job)));
  }
  // Google has started over the days that were changed or deleted on their own: until they are read, the Life would draw them twice.
  const reader = run.readers.get(calendarId);
  if (!run.moved.delete(calendarId) || !reader) return;
  await readAgain(run, reader);
}

const refusedText = { creation: 'Há um evento do Life que não pôde ser enviado.', change: 'Há uma alteração do Life que o Google não aceitou.' };

/**
 * Sends what waits, one at a time. What Google refuses waits on its own; the others stop only at what would fail them
 * too: no internet, no authorization, a usage limit or Google out of order twice in a row. Each job gives its failure;
 * returns whether it went through all of them.
 */
async function sendEach(jobs: (() => Promise<unknown>)[]) {
  let failing = false;
  for (const send of jobs) {
    if (keepsBack()) return false;
    const failure = await send();
    const down = failure instanceof GoogleCalendarHttpError && failure.status >= 500;
    if (failure && googleUnavailable(failure) || down && failing) return false;
    failing = down;
  }
  return true;
}

type PushJob = Awaited<ReturnType<typeof db.listGooglePushJobs>>[number];
type CreateJob = Awaited<ReturnType<typeof db.listGoogleCreateJobs>>[number];

/** Why a commitment cannot go to this agenda with this account; `notify` when the account's status in the Life shows it too. */
function creationWait({ body, inviteEmail }: CreateJob, writer: Access): { problem: string; notify?: boolean } | undefined {
  if (body.attendees?.length && inviteEmail !== writer.credential.email) return { problem: 'Os convites aguardam a conta de envio que você confirmou.' };
  if (body.eventType === 'outOfOffice' && !workspacePrimary(writer)) {
    return { problem: 'O bloqueio aguarda autorização na agenda principal da conta de trabalho.' };
  }
  // Only a new video call needs Meet; the new part of a split series takes the call it already has.
  if (body.conferenceData?.createRequest && !allowsGoogleMeet(writer.calendar)) {
    return { problem: 'Esta agenda não permite criar Google Meet. Confira a conta ou interrompa o envio.', notify: true };
  }
}

/** Creates one commitment in Google, or notes on it why it still waits; the failure of the request is returned. */
async function sendCreation(run: SyncRun, calendar: GoogleCalendar, writer: Access, accessToken: string, job: CreateJob) {
  const { email } = writer.credential;
  const note = async (problem: string, blocked: boolean, shown?: string) => {
    await db.noteGoogleCreationProblem(job.entryId, problem, blocked);
    if (shown) run.unsent.set(email, shown);
    run.changed = true;
  };
  const wait = creationWait(job, writer);
  if (wait) return note(wait.problem, false, wait.notify ? wait.problem : undefined);
  const body = await db.startGoogleCreation(job.entryId);
  if (!body) return;
  try {
    const { event, earlier } = await createGoogleEvent(accessToken, calendar.id, body);
    const sameEvent = isLifeCreation(event, job.remoteId);
    if (!sameEvent || !confirmedOutOfOffice(event, body)) {
      return note(sameEvent ? 'O Google retornou um bloqueio com uma regra de recusa diferente. Confira o compromisso no Google Agenda.'
        : 'O Google retornou outro evento para este identificador. Interrompa o envio e revise o compromisso.', true, refusedText.creation);
    }
    const projection = projectGoogleCalendar(calendar, [event], [{ remoteId: job.remoteId, entryId: job.entryId, confirmed: 1 }],
      event.colorId ? await run.colors(writer.credential) : undefined);
    const entry = projection.entries.find(entry => entry.id === job.entryId);
    if (!entry) throw new Error('O evento chegou ao Google, mas ainda precisa ser confirmado no Life.');
    await db.completeGoogleCreation({ ...job, body }, event, entry, earlier);
    run.changed = true;
  } catch (error) {
    const problem = creationError(error);
    await note(problem, googleRefused(error, 400), problem);
    return error;
  }
}

/** Sends the fields changed in the Life for an event that already exists in Google, or notes on it why they still wait; the failure is returned. */
async function sendChange(run: SyncRun, calendarId: string, { email, accessToken }: Credential, job: PushJob) {
  let arrived = false;
  try {
    const event = await patchGoogleEvent(accessToken, calendarId, job.eventId, job.body, job.notify);
    arrived = true;
    // The change only ends after this cleaning: if it stops halfway, the next sync sends the change again and finishes it.
    if (job.body.recurrence) await dropStrandedOccurrences(accessToken, calendarId, event);
    if (await db.completeGooglePush(calendarId, job, event)) run.moved.add(calendarId);
    run.changed = true;
  } catch (error) {
    const { problem, blocked } = pushError(error);
    // The guests were already told about a change that arrived.
    await db.noteGooglePushProblem(job.entryId, problem, blocked, arrived);
    run.unsent.set(email, blocked ? refusedText.change : problem);
    run.changed = true;
    return error;
  }
}

const errorText = (error: unknown) => errorMessage(error, 'Não foi possível atualizar o Google Agenda.');

/** Why a change of an event did not reach Google, and whether trying again could help. */
function pushError(error: unknown) {
  if (googleRefused(error, 404, 410)) return { problem: 'O evento não existe mais nesta agenda do Google. Sincronize para atualizar.', blocked: true };
  if (googleRefused(error, 400)) return { problem: 'O Google recusou esta mudança. Desfaça-a ou ajuste o evento e salve de novo.', blocked: true };
  if (googleRefused(error, 401, 403)) return { problem: 'O Google recusou a alteração. Confira a permissão de envio desta conta.', blocked: false };
  return { problem: errorText(error), blocked: false };
}

function creationError(error: unknown) {
  if (googleRefused(error, 400)) return 'O Google recusou os dados do evento. Interrompa o envio e revise o compromisso.';
  if (googleRefused(error, 401, 403)) return 'O Google recusou a criação. Confira a permissão de envio desta conta.';
  return errorText(error);
}
