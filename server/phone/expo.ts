/** The accounts the server may use, in place of Android's. Until they are given, the Life's code finds no Google here. */
type Credential = { email: string; accessToken: string };
type Authorize = (email: string) => Promise<Credential>;
let read: Authorize | undefined;
let create: Authorize | undefined;
/** `toCreate` only where the server may write. */
export const useAccounts = (toRead: Authorize, toCreate?: Authorize) => { [read, create] = [toRead, toCreate]; };
const ask = (email: string) => { if (!read) throw new Error('O servidor ainda não tem acesso ao Google.'); return read(email); };
const refuse = () => { throw new Error('Nesta fase o servidor só lê o Google Agenda.'); };
const google = { connect: refuse, authorize: ask, authorizeProfile: refuse, authorizeCreate: (email: string) => create ? create(email) : refuse(), authorizePeople: refuse,
  forgetToken: async () => undefined };
export const requireOptionalNativeModule = (name: string) => name === 'LifeGoogleCalendar' ? google : null;
