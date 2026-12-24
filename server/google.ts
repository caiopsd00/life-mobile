import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { CopyError } from './copies.ts';

/** While the server only compares, this is all it asks Google for: with it, Google itself refuses any change. */
export const readScope = 'https://www.googleapis.com/auth/calendar.readonly';
type Saved = { client?: { id: string; secret: string }; accounts: Record<string, string> };
type Token = { access_token?: string; refresh_token?: string; scope?: string; error?: string };
/** Google no longer takes an authorization: only the user can give another. */
class ExpiredAccess extends CopyError {}

/** The server's own authorization of each Google account, given once by the user on Google's page. Kept only on this computer. */
export function googleAccess(path: string, redirect: string, fetcher: typeof fetch = fetch, now: () => number = Date.now) {
  const read = (): Saved => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Saved : { accounts: {} };
  const save = (next: Saved) => { writeFileSync(`${path}.novo`, JSON.stringify(next), { mode: 0o600 }); renameSync(`${path}.novo`, path); };
  let pending: { state: string; verifier: string; email: string; at: number } | undefined;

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
    connected: () => Object.keys(read().accounts),
    saveClient(id: string, secret: string) {
      if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(id) || !/^[\w-]{10,200}$/.test(secret)) throw new CopyError('Confira o ID e a chave do cliente: um deles não está no formato do Google.');
      const saved = read();
      // An authorization belongs to the client that asked for it.
      save({ client: { id, secret }, accounts: saved.client?.id === id ? saved.accounts : {} });
    },
    start(email: string) {
      const { client } = read();
      if (!client) throw new CopyError('Falta cadastrar o acesso do Google.');
      pending = { state: randomBytes(24).toString('base64url'), verifier: randomBytes(48).toString('base64url'), email, at: now() };
      return `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: readScope, access_type: 'offline', prompt: 'consent', login_hint: email,
        state: pending.state, code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'), code_challenge_method: 'S256',
      })}`;
    },
    async finish(state: string, code: string) {
      const request = pending;
      pending = undefined;
      if (!request || request.state !== state || now() - request.at > 15 * 60_000) throw new CopyError('Esse retorno do Google não é do último pedido feito aqui. Conecte de novo.');
      const answer = await token({ grant_type: 'authorization_code', code, code_verifier: request.verifier, redirect_uri: redirect });
      if (!answer.refresh_token) throw new CopyError('O Google não deu acesso contínuo. Conecte de novo.');
      if (answer.scope !== readScope) throw new CopyError('O Google não deu a permissão de leitura da agenda. Conecte de novo e marque a permissão pedida.');
      // The main agenda of an account has its address as id.
      const primary = await fetcher('https://www.googleapis.com/calendar/v3/users/me/calendarList/primary?fields=id', { headers: { Authorization: `Bearer ${answer.access_token}` }, signal: AbortSignal.timeout(30_000) })
        .then(response => response.json() as Promise<{ id?: string }>).catch(() => ({ id: undefined }));
      if (!primary.id) throw new CopyError('O Google não confirmou qual conta entrou. Confira se a Google Calendar API está ativada no projeto.');
      if (primary.id.toLowerCase() !== request.email.toLowerCase()) throw new CopyError('Você entrou com outra conta. Conecte de novo com a conta que aparece no botão.');
      const saved = read();
      save({ ...saved, accounts: { ...saved.accounts, [request.email]: answer.refresh_token } });
    },
    /** A new access to an account, which lasts longer than a reading. An account whose authorization ended is no longer connected, so the page offers to connect it again. */
    async credential(email: string) {
      const refresh = read().accounts[email];
      if (!refresh) throw new Error('Esta conta ainda não foi conectada ao servidor.');
      try {
        return { email, accessToken: (await token({ grant_type: 'refresh_token', refresh_token: refresh })).access_token };
      } catch (error) {
        const saved = read();
        // Connected again while Google answered, the new authorization stays.
        if (error instanceof ExpiredAccess && saved.accounts[email] === refresh) { delete saved.accounts[email]; save(saved); }
        throw error;
      }
    },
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
