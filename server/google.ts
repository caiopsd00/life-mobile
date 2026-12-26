import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { CopyError } from './copies.ts';

/** What each authorization lets the server do in Google Agenda. Anything else is refused by Google itself, whatever the server asks. */
export const scopes = {
  /** Reads every agenda, and changes none. */
  read: 'https://www.googleapis.com/auth/calendar.readonly',
  /** Reaches only the agendas made with this authorization: none of the user's own. */
  test: 'https://www.googleapis.com/auth/calendar.app.created',
  /** Reads every agenda and changes the events in them: what the server needs to take care of an agenda. It makes and deletes no agenda. */
  write: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
};
export type Purpose = keyof typeof scopes;
type Saved = { client?: { id: string; secret: string }; accounts: Record<string, string>; test?: Record<string, string>; write?: Record<string, string> };
/** Each kind has a place of its own, so one never takes the place of another. */
const places = { read: 'accounts', test: 'test', write: 'write' } as const satisfies Record<Purpose, keyof Saved>;
const whatFor: Record<Purpose, string> = { read: 'de leitura das agendas', test: 'da agenda de teste', write: 'de ver as agendas e mudar os eventos delas' };
type Token = { access_token?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number; id_token?: string; scope?: string; error?: string };
/** Google no longer takes an authorization: only the user can give another. */
class ExpiredAccess extends CopyError {}

/** The account that entered, as Google itself writes it in the answer. */
function accountOf({ id_token: token }: Token) {
  try { return (JSON.parse(Buffer.from(token!.split('.')[1], 'base64url').toString('utf8')) as { email?: string }).email?.toLowerCase(); } catch { return undefined; }
}

/** The server's own authorizations of each Google account, given by the user on Google's page. Kept only on this computer. */
export function googleAccess(path: string, redirect: string, fetcher: typeof fetch = fetch, now: () => number = Date.now) {
  const read = (): Saved => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Saved : { accounts: {} };
  const save = (next: Saved) => { writeFileSync(`${path}.novo`, JSON.stringify(next), { mode: 0o600 }); renameSync(`${path}.novo`, path); };
  const kept = (saved: Saved, purpose: Purpose) => saved[places[purpose]] ?? {};
  const withKept = (saved: Saved, purpose: Purpose, next: Record<string, string>): Saved => ({ ...saved, [places[purpose]]: next });
  /** The accesses still good for a while, by the authorization they come from. */
  const fresh = new Map<string, { accessToken: string; until: number }>();
  let pending: { state: string; verifier: string; email: string; purpose: Purpose; at: number } | undefined;
  /** Until when each authorization is good, as Google said the last time it was used. */
  const ends = new Map<string, number>();
  const noteEnd = (purpose: Purpose, email: string, { refresh_token_expires_in: seconds }: Token) => {
    if (seconds) ends.set(`${purpose} ${email}`, now() + seconds * 1000);
    else ends.delete(`${purpose} ${email}`);
  };

  async function token(body: Record<string, string>) {
    const { client } = read();
    if (!client) throw new CopyError('Falta cadastrar o acesso do Google.');
    const response = await fetcher('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(30_000),
      body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...body }) }).catch(() => { throw new CopyError('Não consegui falar com o Google.'); });
    const answer = await response.json().catch(() => ({})) as Token;
    if (response.ok && answer.access_token) return { ...answer, access_token: answer.access_token };
    if (answer.error === 'invalid_grant') throw new ExpiredAccess('O acesso desta conta venceu ou foi retirado. Conecte de novo.');
    throw new CopyError(`O Google recusou o acesso (${answer.error ?? response.status}).`);
  }

  return {
    hasClient: () => !!read().client,
    connected: (purpose: Purpose = 'read') => Object.keys(kept(read(), purpose)),
    until: (email: string, purpose: Purpose = 'read') => ends.get(`${purpose} ${email}`),
    saveClient(id: string, secret: string) {
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id) || !/^[\w-]{10,200}$/.test(secret)) throw new CopyError('Confira o ID e a chave do cliente: um deles não está no formato do Google.');
      const { client, ...given } = read();
      // An authorization belongs to the client that asked for it.
      save({ client: { id, secret }, ...(client?.id === id ? given : { accounts: {} }) });
    },
    start(email: string, purpose: Purpose = 'read') {
      const { client } = read();
      if (!client) throw new CopyError('Falta cadastrar o acesso do Google.');
      pending = { state: randomBytes(24).toString('base64url'), verifier: randomBytes(48).toString('base64url'), email, purpose, at: now() };
      return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: `openid email ${scopes[purpose]}`, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', login_hint: email,
        state: pending.state, code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'), code_challenge_method: 'S256',
      })}`;
    },
    /** Keeps the authorization Google has just given, and says what it is for. */
    async finish(state: string, code: string) {
      const request = pending;
      pending = undefined;
      if (!request || request.state !== state || now() - request.at > 15 * 60_000) throw new CopyError('Esse retorno do Google não é do último pedido feito aqui. Conecte de novo.');
      const { email, purpose, verifier } = request;
      const answer = await token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect });
      if (!answer.refresh_token) throw new CopyError('O Google não deu acesso contínuo. Conecte de novo.');
      const wanted = scopes[purpose].split(' ');
      const given = (answer.scope ?? '').split(' ').filter(scope => /\/auth\/(?!userinfo\.)/.test(scope));
      // More than what was asked is refused too: what the server cannot do is Google's to guarantee.
      if (given.some(scope => !wanted.includes(scope))) throw new CopyError(`A permissão dada não foi só a ${whatFor[purpose]}. Tente de novo.`);
      // Google asks for each permission in a box of its own, which can be left empty.
      if (wanted.some(scope => !given.includes(scope))) throw new CopyError('Faltou marcar uma permissão na página do Google. Tente de novo e marque todas as que ele mostrar.');
      const entered = accountOf(answer);
      if (!entered) throw new CopyError('O Google não confirmou qual conta entrou. Conecte de novo.');
      if (entered !== email.toLowerCase()) throw new CopyError('Você entrou com outra conta. Conecte de novo com a conta que aparece no botão.');
      const saved = read();
      save(withKept(saved, purpose, { ...kept(saved, purpose), [email]: answer.refresh_token }));
      noteEnd(purpose, email, answer);
      return purpose;
    },
    /** A new access to an account, which lasts longer than a reading. An account whose authorization ended is no longer connected, so the page offers to connect it again. */
    async credential(email: string, purpose: Purpose = 'read') {
      const refresh = kept(read(), purpose)[email];
      if (!refresh) throw new CopyError('Esta conta ainda não foi conectada ao servidor.');
      try {
        const answer = await token({ grant_type: 'refresh_token', refresh_token: refresh });
        if (kept(read(), purpose)[email] === refresh) noteEnd(purpose, email, answer);
        fresh.set(refresh, { accessToken: answer.access_token, until: now() + (answer.expires_in ?? 0) * 1000 });
        return { email, accessToken: answer.access_token };
      } catch (error) {
        const saved = read();
        // Connected again while Google answered, the new authorization stays.
        if (error instanceof ExpiredAccess && kept(saved, purpose)[email] === refresh) {
          const { [email]: _ended, ...others } = kept(saved, purpose);
          save(withKept(saved, purpose, others));
        }
        throw error;
      }
    },
    /** The access to an account while it is good, for who asks often. */
    async current(email: string, purpose: Purpose) {
      const last = fresh.get(kept(read(), purpose)[email] ?? '');
      return last && last.until - now() > 5 * 60_000 ? { email, accessToken: last.accessToken } : this.credential(email, purpose);
    },
    /** Google cancelled an access before its time. */
    forget(token: string) { for (const [authorization, { accessToken }] of fresh) if (accessToken === token) fresh.delete(authorization); },
  };
}
export type GoogleAccess = ReturnType<typeof googleAccess>;

/** Lets the Life's own code read Google and nothing else: any request that could change something stops here. */
export const readOnlyFetch = (fetcher: typeof fetch): typeof fetch => async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method !== 'GET' || url.origin !== 'https://www.googleapis.com') throw new Error('Nesta fase o servidor só lê o Google Agenda.');
  return fetcher(input, init);
};
