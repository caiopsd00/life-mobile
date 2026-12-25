/** The accounts the server may use, in place of Android's. Until they are given, the Life's code finds no Google here. */
type Credential = { email: string; accessToken: string };
let authorize: ((email: string) => Promise<Credential>) | undefined;
export const useAccounts = (next: typeof authorize) => { authorize = next; };
const ask = (email: string) => { if (!authorize) throw new Error('O servidor ainda não tem acesso ao Google.'); return authorize(email); };
const refuse = () => { throw new Error('Nesta fase o servidor só lê o Google Agenda.'); };
const google = { connect: refuse, authorize: ask, authorizeProfile: refuse, authorizeCreate: refuse, authorizePeople: refuse,
  forgetToken: async () => undefined };
export const requireOptionalNativeModule = (name: string) => name === 'LifeGoogleCalendar' ? google : null;
