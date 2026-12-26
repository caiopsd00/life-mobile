import { requireOptionalNativeModule } from 'expo';
import { whenTokenRefused } from './http';
import type { PeopleSource } from './people';

/** The connected Google accounts on this phone: what each one authorized, and the order in which the Life talks to Google. */

export type Credential = { email: string; accessToken: string };
/** Built into the same APK; absent only outside Android, as in the tests. Each call resolves to null when the user gives up. */
const native = requireOptionalNativeModule<{
  connect(): Promise<Credential | null>;
  authorize(email: string, interactive: boolean): Promise<Credential | null>;
  authorizeProfile(email: string): Promise<Credential | null>;
  authorizeCreate(email: string, interactive: boolean): Promise<Credential | null>;
  authorizePeople(email: string, source: PeopleSource, interactive: boolean): Promise<Credential | null>;
  /** Android keeps a token for up to an hour, even one Google has already cancelled. */
  forgetToken(token: string): Promise<void>;
}>('LifeGoogleCalendar');
export const googleCalendarAvailable = native !== null;
if (native) whenTokenRefused(async token => native.forgetToken(token));

function serialQueue() {
  let tail = Promise.resolve();
  return function queue<T>(operation: () => Promise<T>) {
    const pending = tail.then(operation);
    tail = pending.then(() => undefined, () => undefined);
    return pending;
  };
}

/** Syncs and changes in Google run one at a time, so none of them works on top of a half-done one. */
export const queue = serialQueue();
// Android shows one account window at a time.
const authorizing = serialQueue();

/** Asks Android for an account's authorization. */
export function authorize(ask: (google: NonNullable<typeof native>) => Promise<Credential | null>) {
  if (!native) throw new Error('Abra o APK do Life para usar o Google Agenda.');
  return authorizing(() => ask(native));
}

/** The silent authorization of a connected account; `refusal` when Android no longer has it. */
async function silent(email: string, ask: Parameters<typeof authorize>[0], refusal: string) {
  const credential = await authorize(ask);
  if (credential?.email !== email) throw new Error(refusal);
  return credential;
}

export const readCredential = (email: string) =>
  silent(email, google => google.authorize(email, false), 'Autorize novamente esta conta do Google no Life.');
export const writeCredential = (email: string) =>
  silent(email, google => google.authorizeCreate(email, false), 'Autorize novamente o envio de eventos desta conta Google.');
export const peopleCredential = (email: string, source: PeopleSource) =>
  silent(email, google => google.authorizePeople(email, source, false), 'Autorize a busca de contatos da conta em Agendas → Google Agenda.');
export const profileCredential = (email: string) =>
  silent(email, google => google.authorizeProfile(email), 'Conecte de novo esta conta do Google para o Life mostrar a foto dela.');
