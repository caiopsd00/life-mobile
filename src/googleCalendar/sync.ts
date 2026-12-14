import { requireOptionalNativeModule } from 'expo';
import * as db from '../storage';
import { addGoogleMeetConference, allowsGoogleMeet, calendarAccessRank, calendarCanEdit, createGoogleEvent, deleteGoogleEvent, GoogleCalendarHttpError, listGoogleCalendars, listGoogleChanges, listGoogleEventColors, moveGoogleEvent, patchGoogleEvent, type GoogleCalendar, type GoogleEvent } from './api';
import { confirmedOutOfOffice, isWorkspaceAccount, isLifeCreation } from './create';
import { getMyGooglePhoto, mergeSuggestions, queryGooglePeople, warmGoogleContacts, type ContactSuggestion, type PeopleSource } from './people';
import { changedGoogleGroups, mergeGoogleEvents, projectGoogleCalendar, projectGoogleCalendarInBatches } from './projection';
import { errorMessage } from '../text';
import type { RecurringAction } from '../recurringEvents';

type Credential = { email: string; accessToken: string };
export type GoogleSyncResult = { changed: boolean; accounts: number; problems: number };
const native = requireOptionalNativeModule<{
  connect(): Promise<Credential | null>;
  pickProfile?(): Promise<Credential | null>;
  authorize(email: string, interactive: boolean): Promise<Credential | null>;
  authorizeCreate?(email: string, interactive: boolean): Promise<Credential | null>;
  authorizePeople?(email: string, source: PeopleSource, interactive: boolean): Promise<Credential | null>;
}>('LifeGoogleCalendar');
export const googleCalendarAvailable = native !== null;
export const googlePeopleAvailable = typeof native?.authorizePeople === 'function';
export const googleCreationAvailable = typeof native?.authorizeCreate === 'function';

function serialQueue() {
  let tail = Promise.resolve();
  return function queue<T>(operation: () => Promise<T>) {
    const pending = tail.then(operation);
    tail = pending.then(() => undefined, () => undefined);
    return pending;
  };
}

const queue = serialQueue();
const authorize = serialQueue();
let automatic: Promise<GoogleSyncResult> | undefined;

const errorText = (error: unknown) => errorMessage(error, 'Não foi possível atualizar o Google Agenda.');
const noResult: GoogleSyncResult = { changed: false, accounts: 0, problems: 0 };

export function syncGoogleCalendars() {
  if (!native) return Promise.resolve(noResult);
  if (!automatic) {
    automatic = queue(() => synchronize()).finally(() => { automatic = undefined; });
  }
  return automatic;
}

export function connectGoogle(email?: string) {
  return queue(async () => {
    if (!native) throw new Error('Abra o Life em um build de desenvolvimento para conectar ao Google.');
    const credential = await authorize(() => email ? native.authorize(email, true) : native.connect());
    if (!credential) return null;
    await db.connectGoogleAccount(credential.email);
    return synchronize(credential);
  });
}

export const disconnectGoogle = (email: string) => queue(async () => {
  for (const source of ['contacts', 'directory']) peopleSessions.delete(`${email}:${source}`);
  await db.disconnectGoogleAccount(email);
});
export const sendQueuedGoogleCreation = () => queue(() => synchronize());
export const stopGoogleCreation = (entryId: string) => queue(() => db.cancelGoogleCreation(entryId));

export const createMeetForGoogleEvent = (entryId: string, requestId: string) => queue(async () => {
  if (!native?.authorizeCreate) throw new Error('Abra o Life em um build Android para criar o Google Meet.');
  const target = await db.googleMeetTarget(entryId);
  if (!target) throw new Error('Sincronize o evento em uma agenda Google com permissão de escrita e suporte ao Meet.');
  const credential = await authorize(() => native.authorizeCreate!(target.email, false));
  if (!credential || credential.email !== target.email) throw new Error('Autorize novamente o envio de eventos desta conta Google.');
  try {
    const event = await addGoogleMeetConference(credential.accessToken, target.sourceId, target.eventId, requestId);
    await db.saveGoogleConference(entryId, target.sourceId, event);
  } catch (error) {
    if (error instanceof GoogleCalendarHttpError && error.status === 412) {
      throw new Error('O evento mudou no Google durante a solicitação. Tente criar o Meet novamente.');
    }
    if (error instanceof GoogleCalendarHttpError && !error.limited && (error.status === 401 || error.status === 403 || error.status === 400)) {
      throw new Error('O Google recusou o Meet. Confira a permissão de escrita e as regras desta agenda.');
    }
    throw error;
  }
});

/**
 * Deletes a Google event, or the chosen part of a series, in Google right away and then in the Life. Without a
 * connection nothing changes, so a deleted event never comes back with the next sync.
 */
export const removeGoogleEvent = (entryId: string, action?: RecurringAction, notify = false) => queue(async () => {
  if (!native?.authorizeCreate) throw new Error('Abra o Life em um build Android para excluir eventos do Google.');
  const plans = action?.scope === 'until' ? await db.planGoogleRangeDeletion(action) : [await db.planGoogleDeletion(entryId, action)];
  const credential = await authorize(() => native.authorizeCreate!(plans[0].email, false));
  if (!credential || credential.email !== plans[0].email) throw new Error('Autorize novamente o envio de eventos desta conta Google.');
  // Each occurrence finishes on its own: if one fails, the ones already deleted stay deleted in both places.
  for (const [index, plan] of plans.entries()) {
    try {
      if (plan.recurrence) {
        const series = await patchGoogleEvent(credential.accessToken, plan.sourceId, plan.eventId, { recurrence: plan.recurrence }, notify);
        await db.finishGoogleDeletion(plan, series);
        await dropStrandedOccurrences(credential.accessToken, plan.sourceId, series);
      } else {
        await deleteGoogleEvent(credential.accessToken, plan.sourceId, plan.eventId, notify);
        await db.finishGoogleDeletion(plan);
      }
    } catch (error) {
      // Already gone from Google: the Life only catches up.
      if (error instanceof GoogleCalendarHttpError && error.status === 404 && !plan.recurrence) { await db.finishGoogleDeletion(plan); continue; }
      const done = plans.length > 1 && index ? ` ${index} de ${plans.length} ocorrências já foram excluídas.` : '';
      if (error instanceof GoogleCalendarHttpError && !error.limited && (error.status === 403 || error.status === 400)) {
        throw new Error(`O Google recusou a exclusão. Confira a permissão de escrita desta agenda.${done}`);
      }
      if (done && error instanceof Error) throw new Error(`${error.message}${done}`);
      throw error;
    }
  }
});

/** Moves a Google event, or a whole series, to another agenda of the same account, e-mailing the guests only if asked. */
export const moveGoogleEventToAgenda = (entryId: string, calendarId: string, notify = false) => queue(async () => {
  if (!native?.authorizeCreate) throw new Error('Abra o Life em um build Android para mudar a agenda de eventos do Google.');
  const plan = await db.planGoogleMove(entryId, calendarId);
  const credential = await authorize(() => native.authorizeCreate!(plan.email, false));
  if (!credential || credential.email !== plan.email) throw new Error('Autorize novamente o envio de eventos desta conta Google.');
  try {
    await moveGoogleEvent(credential.accessToken, plan.sourceId, plan.eventId, plan.destination, notify);
  } catch (error) {
    if (error instanceof GoogleCalendarHttpError && !error.limited && (error.status === 403 || error.status === 400)) {
      throw new Error('O Google recusou a mudança de agenda. Só o organizador muda a agenda, e só de eventos comuns.');
    }
    throw error;
  }
  await db.finishGoogleMove(plan);
});

/**
 * After the Life shortens a series in Google, deletes the occurrences of it that had been changed on their own and
 * now fall after its end, as Google Agenda does with "this and following"; Google would keep them as stray copies.
 */
async function dropStrandedOccurrences(token: string, sourceId: string, series: GoogleEvent) {
  const gone: string[] = [];
  for (const eventId of await db.strandedGoogleExceptions(sourceId, series)) {
    try {
      await deleteGoogleEvent(token, sourceId, eventId);
      gone.push(eventId);
    } catch (error) {
      if (error instanceof GoogleCalendarHttpError && error.status === 404) gone.push(eventId);
      else break;
    }
  }
  await db.cancelStoredGoogleOccurrences(sourceId, gone);
}

export function setGoogleCreationPermission(email: string, enable: boolean) {
  return queue(async () => {
    if (!native?.authorizeCreate) throw new Error('Atualize o build Android do Life para permitir o envio ao Google Agenda.');
    if (enable) {
      const credential = await authorize(() => native.authorizeCreate!(email, true));
      if (!credential) return null;
      if (credential.email !== email) throw new Error('Autorize a mesma conta Google que está conectada ao Life.');
      await db.setGoogleWritePermission(email, true);
      const result = await synchronize(undefined, credential);
      return { ...result, changed: true };
    }
    await db.setGoogleWritePermission(email, false);
    return { changed: true, accounts: (await db.listGoogleAccounts()).length, problems: 0 };
  });
}

type PeopleSession = { credential: Credential; expires: number; warm?: Promise<unknown>; results: Map<string, ContactSuggestion[]> };
export const googleProfilePhotoAvailable = typeof native?.pickProfile === 'function';

export async function chooseGoogleProfilePhoto() {
  if (!native?.pickProfile) throw new Error('Abra o APK do Life para usar a foto da sua conta Google.');
  const credential = await authorize(() => native.pickProfile!());
  if (!credential) return null;
  const url = await getMyGooglePhoto(credential.accessToken);
  if (!url) throw new Error('A conta Google selecionada não tem uma foto de perfil disponível.');
  return { email: credential.email, url };
}

const peopleSessions = new Map<string, Promise<PeopleSession>>();

export function setGooglePeopleAccess(email: string, source: PeopleSource, enabled: boolean) {
  return queue(async () => {
    if (!native?.authorizePeople) throw new Error('Atualize o build Android do Life para buscar contatos do Google.');
    if (enabled) {
      const credential = await authorize(() => native.authorizePeople!(email, source, true));
      if (!credential) return null;
      if (credential.email !== email) throw new Error('Selecione a conta Google da agenda.');
      peopleSessions.set(`${email}:${source}`, Promise.resolve({ credential, expires: Date.now() + 300_000, results: new Map() }));
    } else {
      peopleSessions.delete(`${email}:${source}`);
    }
    await db.setGooglePeoplePermission(email, source, enabled);
    return { changed: true, accounts: (await db.listGoogleAccounts()).length, problems: 0 };
  });
}

async function peopleSession(email: string, source: PeopleSource): Promise<PeopleSession> {
  const key = `${email}:${source}`;
  const existing = peopleSessions.get(key);
  if (existing) {
    const session = await existing;
    if (session.expires > Date.now()) return session;
    if (peopleSessions.get(key) !== existing) return peopleSession(email, source);
  }
  const request = authorize(async () => {
    const credential = await native?.authorizePeople?.(email, source, false);
    if (!credential || credential.email !== email) throw new Error('Autorize a busca de contatos da conta em Agendas → Google Agenda.');
    return { credential, expires: Date.now() + 300_000, results: new Map<string, ContactSuggestion[]>() };
  });
  peopleSessions.set(key, request);
  try { return await request; }
  catch (error) {
    if (peopleSessions.get(key) === request) peopleSessions.delete(key);
    throw error;
  }
}

export async function searchGooglePeople(email: string, text: string, signal?: AbortSignal) {
  const query = text.trim().slice(0, 254);
  if (!googlePeopleAvailable || query.length < 2 || signal?.aborted) return [];
  const account = (await db.listGoogleAccounts()).find(account => account.email === email);
  const sources: PeopleSource[] = [];
  if (account?.contactsEnabled) sources.push('contacts');
  if (account?.directoryEnabled) sources.push('directory');
  if (!sources.length) throw new Error('Ative a busca de contatos desta conta em Agendas → Google Agenda.');
  const results = await Promise.allSettled(sources.map(async source => {
    const session = await peopleSession(email, source);
    if (signal?.aborted) return [];
    const cached = session.results.get(query);
    if (cached) return cached;
    if (source === 'contacts') {
      session.warm ??= warmGoogleContacts(session.credential.accessToken).catch(error => {
        session.warm = undefined;
        throw error;
      });
      await session.warm;
    }
    if (signal?.aborted) return [];
    const found = await queryGooglePeople(session.credential.accessToken, source, query, signal);
    if (session.results.size >= 80) session.results.clear();
    session.results.set(query, found);
    return found;
  }));
  if (signal?.aborted) return [];
  const available = results.filter(result => result.status === 'fulfilled');
  if (!available.length) {
    const failed = results[0];
    throw failed.status === 'rejected' ? failed.reason : new Error('Não foi possível acessar os contatos.');
  }
  return mergeSuggestions(available.flatMap(result => result.value));
}

type Candidate = { calendar: GoogleCalendar; credential: Credential; rank: number };

/** Why a change of notifications or color did not reach Google, and whether trying again could help. */
function pushError(error: unknown) {
  if (error instanceof GoogleCalendarHttpError && (error.status === 404 || error.status === 410)) {
    return { problem: 'O evento não existe mais nesta agenda do Google. Sincronize para atualizar.', blocked: true };
  }
  if (error instanceof GoogleCalendarHttpError && error.status === 400) {
    return { problem: 'O Google recusou esta mudança. Desfaça-a ou ajuste o evento e salve de novo.', blocked: true };
  }
  if (error instanceof GoogleCalendarHttpError && !error.limited && (error.status === 401 || error.status === 403)) {
    return { problem: 'O Google recusou a alteração. Confira a permissão de envio desta conta.', blocked: false };
  }
  return { problem: errorText(error), blocked: false };
}

function creationError(error: unknown) {
  if (error instanceof GoogleCalendarHttpError && error.status === 400) return 'O Google recusou os dados do evento. Interrompa o envio e revise o compromisso.';
  if (error instanceof GoogleCalendarHttpError && !error.limited && (error.status === 401 || error.status === 403)) {
    return 'O Google recusou a criação. Confira a permissão de envio desta conta.';
  }
  return errorText(error);
}

async function synchronize(initial?: Credential, writeCredential?: Credential): Promise<GoogleSyncResult> {
  if (!native) return noResult;
  const accounts = await db.listGoogleAccounts();
  if (!accounts.length) return noResult;
  const sources = await db.listGoogleSources();
  const byId = new Map(sources.map(source => [source.id, source]));
  const available = new Map<string, Candidate>();
  const writers = new Map<string, Candidate>();
  const primaryAccounts = new Map<string, string>();
  const writeTokens = new Map<string, Credential>();
  if (writeCredential) writeTokens.set(writeCredential.email, writeCredential);
  const checkedAccounts = new Set<string>();
  const problems = new Map<string, string>();
  let changed = false;
  let colors: Awaited<ReturnType<typeof listGoogleEventColors>> | undefined;
  const colorPalette = async (authorization: Credential) =>
    colors ??= await listGoogleEventColors(authorization.accessToken).catch(() => ({}));

  for (const account of accounts) {
    try {
      const credential = initial?.email === account.email ? initial : await authorize(() => native!.authorize(account.email, false));
      if (!credential || credential.email !== account.email) throw new Error('Autorize novamente esta conta do Google no Life.');
      const { items } = await listGoogleCalendars(credential.accessToken);
      if (items.some(calendar => typeof calendar?.id !== 'string' || !calendar.id)) throw new Error('O Google não retornou a lista completa de agendas.');
      if (!items.some(calendar => calendarAccessRank(calendar.accessRole))) {
        throw new Error('O Google não retornou agendas acessíveis. A cópia no aparelho foi preservada.');
      }
      checkedAccounts.add(account.email);
      for (const calendar of items) {
        const rank = calendarAccessRank(calendar.accessRole);
        if (!rank) continue;
        if (calendar.primary === true) primaryAccounts.set(calendar.id, credential.email);
        const current = available.get(calendar.id);
        const preferred = byId.get(calendar.id)?.email;
        if (!current || rank > current.rank || (rank === current.rank && credential.email === preferred)) {
          available.set(calendar.id, { calendar, credential, rank });
        }
        const currentWriter = writers.get(calendar.id);
        if (account.canCreate && calendarCanEdit(rank)) {
          const workspacePrimary = calendar.primary === true && isWorkspaceAccount(credential.email);
          const currentPrimary = currentWriter?.calendar.primary === true && isWorkspaceAccount(currentWriter.credential.email);
          if (!currentWriter || (workspacePrimary !== currentPrimary ? workspacePrimary :
            rank > currentWriter.rank || (rank === currentWriter.rank && credential.email === byId.get(calendar.id)?.writeEmail))) {
            writers.set(calendar.id, { calendar, credential, rank });
          }
        }
      }
    } catch (error) {
      problems.set(account.email, errorText(error));
    }
  }

  for (const [id, { calendar, credential, rank }] of available) {
    const previous = byId.get(id);
    // Keep the last offline copy if a temporarily unavailable account had higher access.
    if (previous?.email && !checkedAccounts.has(previous.email) && previous.rank > rank) continue;
    const token = previous?.email === credential.email && previous.rank === rank ? previous.token : undefined;
    try {
      const delta = await listGoogleChanges(credential.accessToken, id, token);
      const primaryEmail = primaryAccounts.get(id) ??
        (previous?.primaryEmail && !checkedAccounts.has(previous.primaryEmail) ? previous.primaryEmail : undefined);
      const defaults = calendar.defaultReminders ?? [];
      const source = { id, email: credential.email, rank, token: delta.nextSyncToken, defaults, ...(primaryEmail ? { primaryEmail } : {}) };
      if (delta.full || delta.items.length || JSON.stringify(previous?.defaults ?? []) !== JSON.stringify(defaults)) {
        const defaultsChanged = JSON.stringify(previous?.defaults ?? []) !== JSON.stringify(defaults);
        const prior = delta.full ? [] : defaultsChanged ? await db.readGoogleEvents(id) : await db.readGoogleEventFamilies(id, delta.items);
        const events = mergeGoogleEvents(prior, delta.items);
        const groups = delta.full || defaultsChanged ? undefined : changedGoogleGroups(prior, events);
        const affected = groups?.after ?? events;
        const eventColors = affected.some(event => event.colorId) ? await colorPalette(credential) : undefined;
        const links = await db.listGoogleCreationLinks(id);
        const projection = await projectGoogleCalendarInBatches(calendar, affected, links, eventColors, groups?.newById);
        const removedEntryIds = groups ? (await projectGoogleCalendarInBatches(calendar, groups.before, links, undefined, groups.oldById)).entries.map(entry => entry.id) : undefined;
        const retained = new Set(events.map(event => event.id));
        const original = new Set(prior);
        await db.saveGoogleSource(source, projection.calendar, {
          events: delta.full ? events : events.filter(event => !original.has(event)),
          entries: projection.entries, ...(removedEntryIds ? { removedEntryIds } : {}),
          removedEvents: delta.full ? undefined : prior.filter(event => !retained.has(event.id)).map(event => event.id),
        });
        changed = true;
        if (projection.ignored > affected.filter(event => event.status === 'cancelled').length) {
          problems.set(credential.email, 'Alguns eventos do Google usam um formato que o Life ainda não exibe.');
        }
      } else {
        await db.advanceGoogleSource(source);
        if (primaryEmail !== (previous?.primaryEmail ?? undefined)) changed = true;
      }
    } catch (error) {
      if (error instanceof GoogleCalendarHttpError && error.status === 404 && previous?.email === credential.email && accounts.length === 1) {
        await db.retireGoogleSource(previous);
        changed = true;
      } else {
        problems.set(credential.email, errorText(error));
      }
    }
  }
  for (const [id, { calendar }] of available) {
    const writer = writers.get(id);
    if (writer || checkedAccounts.size === accounts.length) {
      changed = await db.setGoogleWriteDestination(id, writer?.credential.email ?? null, !!writer && allowsGoogleMeet(writer.calendar)) || changed;
    }
    if (!writer || !native.authorizeCreate) continue;
    const email = writer.credential.email;
    const jobs = await db.listGoogleCreateJobs(id);
    const pushes = await db.listGooglePushJobs(id);
    if (!jobs.length && !pushes.length) continue;
    let writeToken = writeTokens.get(email);
    try {
      if (!writeToken) {
        const authorized = await authorize(() => native!.authorizeCreate!(email, false));
        if (!authorized || authorized.email !== email) throw new Error('Autorize novamente o envio de eventos desta conta Google.');
        writeToken = authorized;
        writeTokens.set(email, authorized);
      }
    } catch (error) {
      problems.set(email, creationError(error));
      continue;
    }
    for (const job of jobs) {
      if (job.body.attendees?.length && job.inviteEmail !== email) {
        const problem = 'Os convites aguardam a conta de envio que você confirmou.';
        await db.noteGoogleCreationProblem(job.entryId, problem, false);
        changed = true;
        continue;
      }
      if (job.body.eventType === 'outOfOffice' && !(writer.calendar.primary === true && isWorkspaceAccount(email))) {
        await db.noteGoogleCreationProblem(job.entryId, 'O bloqueio aguarda autorização na agenda principal da conta de trabalho.', false);
        changed = true;
        continue;
      }
      if (job.body.conferenceData && !allowsGoogleMeet(writer.calendar)) {
        const problem = 'Esta agenda não permite criar Google Meet. Confira a conta ou interrompa o envio.';
        await db.noteGoogleCreationProblem(job.entryId, problem, false);
        problems.set(email, problem);
        changed = true;
        continue;
      }
      if (!await db.startGoogleCreation(job.entryId)) continue;
      try {
        const event = await createGoogleEvent(writeToken.accessToken, id, job.body);
        const sameEvent = isLifeCreation(event, job.remoteId);
        if (!sameEvent || !confirmedOutOfOffice(event, job.body)) {
          const issue = sameEvent ? 'O Google retornou um bloqueio com uma regra de recusa diferente. Confira o compromisso no Google Agenda.'
            : 'O Google retornou outro evento para este identificador. Interrompa o envio e revise o compromisso.';
          await db.noteGoogleCreationProblem(job.entryId, issue, true);
          problems.set(email, 'Há um evento do Life que não pôde ser enviado.');
          changed = true;
          continue;
        }
        const projection = projectGoogleCalendar(calendar, [event], [{ remoteId: job.remoteId, entryId: job.entryId, confirmed: 1 }],
          event.colorId ? await colorPalette(writer.credential) : undefined);
        const entry = projection.entries.find(entry => entry.id === job.entryId);
        if (!entry) throw new Error('O evento chegou ao Google, mas ainda precisa ser confirmado no Life.');
        await db.completeGoogleCreation(job, event, entry);
        changed = true;
      } catch (error) {
        const blocked = error instanceof GoogleCalendarHttpError && error.status === 400;
        const problem = creationError(error);
        await db.noteGoogleCreationProblem(job.entryId, problem, blocked);
        problems.set(email, problem);
        changed = true;
        if (!blocked) break;
      }
    }
    // Notifications and colors changed in the Life for events that already exist in Google.
    for (const push of pushes) {
      try {
        const event = await patchGoogleEvent(writeToken.accessToken, id, push.eventId, push.body, push.notify);
        await db.completeGooglePush(id, push, event);
        changed = true;
        if (push.body.recurrence) await dropStrandedOccurrences(writeToken.accessToken, id, event);
      } catch (error) {
        const { problem, blocked } = pushError(error);
        await db.noteGooglePushProblem(push.entryId, problem, blocked);
        problems.set(email, blocked ? 'Há uma alteração do Life que o Google não aceitou.' : problem);
        changed = true;
        if (!blocked) break;
      }
    }
  }
  // An incomplete or offline account listing must not purge existing local copies.
  if (checkedAccounts.size === accounts.length) {
    for (const source of sources) {
      if (source.email && !available.has(source.id) && checkedAccounts.has(source.email)) {
        await db.retireGoogleSource(source);
        changed = true;
      }
    }
  }
  for (const { email } of accounts) await db.noteGoogleSync(email, problems.get(email) ?? null);
  return { changed, accounts: accounts.length, problems: problems.size };
}
