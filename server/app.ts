import { rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { attachmentType, maxAttachmentBytes } from '../core/assistant/attachmentFormat.ts';
import type { KeptCopy } from '../core/protocol/copyFormat.ts';
import type { MirrorBatch, MirrorRange } from '../core/protocol/mirrorFormat.ts';
import { notReleased } from '../core/protocol/phaseFormat.ts';
import type { ViewQuestion } from '../core/protocol/viewFormat.ts';
import type { KeyKind } from '../core/protocol/openRouterPassage.ts';
import type { AttachmentStore } from './attachments.ts';
import { readBytes } from './bytes.ts';
import { CopyError, type Copies } from './copies.ts';
import type { ExchangeRange, ExchangeRequest } from '../core/protocol/exchangeFormat.ts';
import type { ActionRequest } from '../core/protocol/pageActions.ts';
import type { GoogleAccess } from './google.ts';
import { googlePage } from './googlePage.ts';
import type { KeptLife } from './keptLife.ts';
import type { LifePhase } from './life/life.ts';
import type { PhoneMirror } from './mirror.ts';
import { deviceAddresses, isPrivateIPv6 } from './network.ts';
import type { OpenRouterPassage } from './openRouter.ts';
import { type PanelPassage, panelPassage } from './panel.ts';
import { describePhases, lifeActions, testActions } from './phases.ts';
import type { GoogleReading } from './reading.ts';
import type { LifeView } from './viewing.ts';
import type { WebPage } from './webPage.ts';
import { Unanswered } from './worker.ts';
import type { WritingTests } from './writingTest.ts';

const MAX_JSON = 4_000_000;
/** What the phone tells and what it asks can go together, and an agenda file comes whole from the page. */
const MAX_EXCHANGE = 16_000_000;
const MAX_PIECE = 8_000_000;

/**
 * The Life's server. It listens only on this computer; the private network brings the requests in and says which device
 * each one came from. Only the listed devices are answered, and `hosts` keeps a site open in a browser from reaching it by another name.
 */
export function createLifeServer({ copies, released, hosts, devices, google, reading, writing, mirror, view, life, openRouter, attachments, panel = panelPassage(), web, addressesOf = deviceAddresses }: {
  copies: Copies; released: () => number; hosts: string[]; devices: string[]; google: GoogleAccess; reading: GoogleReading; writing: WritingTests; mirror: PhoneMirror; view: LifeView; life: KeptLife; openRouter: OpenRouterPassage; attachments: AttachmentStore; panel?: PanelPassage; web: WebPage; addressesOf?: typeof deviceAddresses;
}) {
  const origin = `https://${hosts[0]}`;

  /** The phone is sending more than fits in one request. */
  let many = false;
  const byIPv6 = new Map<string, boolean>();
  /** A browser may come by the IPv6 address of a device that is listed by its IPv4. */
  async function isListed(address: unknown) {
    if (typeof address !== 'string') return false;
    if (devices.includes(address)) return true;
    if (!isPrivateIPv6(address)) return false;
    try {
      if (!byIPv6.has(address)) byIPv6.set(address, (await addressesOf(address)).some(other => devices.includes(other)));
      return byIPv6.get(address)!;
    } catch (error) { console.error(error); return false; }
  }

  /** The accounts the server uses to change the agendas it keeps. */
  function writers({ accounts }: LifePhase) {
    const allowed = new Set(google.connected('write'));
    return (accounts ?? reading.accounts().map(({ email }) => email)).map(email => ({ email, connected: allowed.has(email), until: google.until(email, 'write') }));
  }
  /** Without its database, the server still shows the other steps, with the copies to go back to. */
  const lifeNow = (): Promise<LifePhase> => life.phase().catch((error: unknown) => {
    console.error(error);
    return { keeps: false, stopped: false, problems: [], broken: error instanceof Unanswered ? 'O servidor ainda está abrindo o Life dele. Tente de novo em um instante.' : 'O servidor não conseguiu abrir o Life dele. O Claude confere.' };
  });
  async function describeLife() {
    const phase = await lifeNow();
    const accounts = writers(phase);
    const of = (connected: boolean) => accounts.filter(account => account.connected === connected).map(({ email }) => email);
    return { ...phase, authorized: of(true), missing: of(false) };
  }

  /** The pages the browser opens to connect Google; closed until that step is released. */
  async function page(request: IncomingMessage, url: URL): Promise<{ status?: number; html?: string; location?: string }> {
    if (released() < 2) return { status: 404, html: notReleased };
    const show = async (message?: string) => ({ html: googlePage({ hasClient: google.hasClient(), accounts: reading.accounts(), test: released() >= 3 ? writing.state() : undefined, writers: released() >= 5 ? writers(await lifeNow()) : undefined, redirect: `${origin}/google/retorno`, message }) });
    try {
      if (request.method === 'GET' && url.pathname === '/google') return await show();
      if (request.method === 'GET' && url.pathname === '/google/retorno') {
        const code = url.searchParams.get('code');
        if (!code) return show('O Google não liberou o acesso. Se for a conta do trabalho, a empresa pode ter bloqueado.');
        const purpose = await google.finish(url.searchParams.get('state') ?? '', code);
        if (purpose === 'test') return show(`Agenda de teste autorizada. Volte ao Life e toque em “${testActions.first}”.`);
        if (purpose === 'write') {
          await life.connected();
          return await show(writers(await lifeNow()).every(account => account.connected) ? 'Tudo permitido. Volte ao Life do celular e escolha as agendas.' : 'Conta permitida. Falta a próxima.');
        }
        const all = reading.accounts().every(account => account.connected);
        if (all) void reading.run();
        return show(all ? 'Tudo conectado. Pode voltar ao Life.' : 'Conta conectada. Falta a próxima.');
      }
      if (request.method !== 'POST' || request.headers.origin !== origin) return { status: 403, html: 'Pedido recusado.' };
      const form = new URLSearchParams((await readBytes(request, 10_000)).toString('utf8'));
      if (url.pathname === '/google/cliente') { google.saveClient((form.get('id') ?? '').trim(), (form.get('secret') ?? '').trim()); return show('Acesso salvo. Agora conecte cada conta.'); }
      const test = url.pathname === '/google/teste' && released() >= 3 && writing.state().email;
      if (test) return { location: google.start(test, 'test') };
      const writer = url.pathname === '/google/escrever' && released() >= 5 && writers(await lifeNow()).find(({ email }) => email === form.get('email'));
      if (writer) return { location: google.start(writer.email, 'write') };
      const account = url.pathname === '/google/conectar' && reading.accounts().find(({ email }) => email === form.get('email'));
      return account ? { location: google.start(account.email) } : { status: 404, html: 'Endereço desconhecido.' };
    } catch (error) {
      if (error instanceof CopyError) return show(error.message);
      throw error;
    }
  }

  /** A photo on the page is asked for by the browser itself, which says that it is this page asking. */
  const fromHere = (request: IncomingMessage) => request.headers['x-life'] === '1' || request.method === 'GET' && request.headers['sec-fetch-site'] === 'same-origin';
  async function attachment(request: IncomingMessage, key: string): Promise<Answer> {
    if (!key) return { body: { keys: attachments.list() } };
    if (request.method === 'PUT') { attachments.keep(key, await readBytes(request, maxAttachmentBytes)); return { body: { ok: true } }; }
    if (request.method === 'DELETE') {
      // Another page can still have in its draft what a message already took.
      if (!(await life.attachments()).includes(key)) attachments.drop(key);
      return { body: { ok: true } };
    }
    const bytes = request.method === 'GET' ? attachments.read(key) : undefined;
    if (!bytes) return { status: 404, body: { error: 'Este anexo não está no servidor do Life.' } };
    const type = attachmentType(key)!;
    return { bytes, headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=3600', 'Cross-Origin-Resource-Policy': 'same-origin', ...(type.startsWith('image/') ? {} : { 'Content-Disposition': 'attachment' }) } };
  }

  /** `body` goes as JSON; a piece of a copy goes as it is; `by` answers on its own, in parts. */
  type Answer = { status?: number; body: unknown } | { bytes: Buffer; headers?: Record<string, string> } | { by: (response: ServerResponse) => Promise<void> };
  async function answer(request: IncomingMessage, url: URL): Promise<Answer> {
    const readJson = async (limit = MAX_JSON) => {
      try { return JSON.parse((await readBytes(request, limit)).toString('utf8')) as unknown; } catch (error) { if (error instanceof CopyError) throw error; throw new CopyError('Pedido inválido.'); }
    };
    const [, root, what, id, action] = url.pathname.split('/');
    if (root !== 'api') return { status: 404, body: { error: 'Endereço desconhecido.' } };
    if (request.method === 'GET' && what === 'fases') return { body: { phases: describePhases(released(), copies.list(), released() >= 2 ? reading.state() : undefined, `${origin}/google`, released() >= 3 ? writing.state() : undefined, released() >= 4 ? { address: origin, mirror: await mirror.state() } : undefined, released() >= 5 ? await describeLife() : undefined) } };
    if (what === 'anexos' && fromHere(request)) {
      if (released() < 5) throw new CopyError(notReleased);
      return attachment(request, id);
    }
    // Neither this header nor the one below can be sent by a page of another site without this server's permission.
    if (what === 'painel' && request.headers['x-painel'] === '1') {
      if (released() < 5) throw new CopyError(notReleased);
      return panel(url.pathname.slice('/api/painel/'.length), request);
    }
    if (request.headers['x-life'] !== '1') return { status: 403, body: { error: 'Pedido recusado.' } };
    if (request.method === 'POST' && what === 'fases' && id === '2') {
      if (released() < 2) throw new CopyError(notReleased);
      if (reading.accounts().some(account => !account.connected)) throw new CopyError('Conecte primeiro as contas do Google.');
      void reading.run();
      return { body: { ok: true } };
    }
    if (request.method === 'POST' && what === 'fases' && id === '3') {
      if (released() < 3) throw new CopyError(notReleased);
      const { allowed, done } = writing.state();
      if (!allowed) throw new CopyError('Autorize primeiro a agenda de teste no Google.');
      if (done !== undefined) throw new CopyError('O teste está rodando. Espere ele terminar.');
      const { action: asked } = await readJson() as { action?: string };
      if (asked === testActions.remove) await writing.remove();
      else if (asked === testActions.first || asked === testActions.again) void writing.run();
      else throw new CopyError('Pedido inválido.');
      return { body: { ok: true } };
    }
    if (request.method === 'POST' && what === 'espelho') {
      if (released() < 4) throw new CopyError(notReleased);
      if (!id) {
        const batch = await readJson() as MirrorBatch;
        const { taken, ...found } = await mirror.receive(batch);
        if (taken && batch.changes.length) { if (batch.last) { reading.phoneChanged(batch.changes, many); many = false; } else many = true; }
        return { body: released() >= 5 ? { ...found, exchange: true } : found };
      }
      if (id === 'conferir') return { body: await mirror.compare(await readJson() as MirrorRange) };
      if (id === 'conferido') {
        const { line, rows } = await readJson() as { line: string; rows: number };
        mirror.compared(line, rows);
        return { body: { ok: true } };
      }
    }
    if (request.method === 'POST' && what === 'fases' && id === '4') {
      if (released() < 4) throw new CopyError(notReleased);
      mirror.askToCompare();
      return { body: { ok: true } };
    }
    const kept = released() >= 5;
    if (kept && what === 'troca') mirror.fallBehind();
    if (request.method === 'POST' && what === 'fases' && id === '5') {
      if (!kept) throw new CopyError(notReleased);
      const { action: asked } = await readJson() as { action?: string };
      if (asked === lifeActions.compare) await life.askToCompare();
      else if (asked === lifeActions.release) await life.release();
      else throw new CopyError('Pedido inválido.');
      return { body: { ok: true } };
    }
    if (what === 'openrouter') {
      if (!kept) throw new CopyError(notReleased);
      if (id !== 'chaves') return { by: response => openRouter.pass(url.pathname.slice('/api/openrouter/'.length), url.search, request, response) };
      if (request.method === 'POST') { const { kind, key } = await readJson() as { kind: KeyKind; key: string | null }; openRouter.keep(kind, key); }
      return { body: openRouter.keys() };
    }
    if (request.method === 'GET' && what === 'troca' && id === 'marca') {
      if (!kept) throw new CopyError(notReleased);
      return { body: await life.mark() };
    }
    if (request.method === 'POST' && (what === 'troca' || what === 'vida' && id)) {
      if (!kept) throw new CopyError(notReleased);
      if (what === 'vida') return { body: await life.run(id, await readJson(MAX_EXCHANGE) as ActionRequest) };
      if (!id) return { body: await life.exchange(await readJson(MAX_EXCHANGE) as ExchangeRequest) };
      if (id === 'conferir') return { body: await life.compare(await readJson() as ExchangeRange) };
      if (id === 'conferido') {
        const { line, rows } = await readJson() as { line: string; rows: number };
        await life.compared(line, rows);
        return { body: { ok: true } };
      }
      if (id === 'copia') {
        const { path, phone } = await life.copy();
        try { return { body: { name: copies.keep(path, phone).name } }; } finally { rmSync(path, { force: true }); }
      }
      if (id === 'devolver') {
        await life.giveBack((await readJson() as { parts: string[] }).parts);
        return { body: { ok: true } };
      }
    }
    if (what === 'vida' && !id) {
      const from = kept && await life.whole() ? life : view;
      const found = request.method === 'GET' ? await from.state() : request.method === 'POST' ? await from.ask(await readJson() as ViewQuestion) : undefined;
      if (!found) throw new CopyError('Ainda não há o que mostrar. No celular, abra “Life no servidor” e faça a cópia.');
      return { body: found };
    }
    if (request.method === 'GET' && what === 'copias') {
      return { body: { copies: copies.list().map(({ name, at, version, counts, beforeRestore }): KeptCopy => ({ name, at, version, counts, beforeRestore })) } };
    }
    if (request.method === 'GET' && what === 'copia' && id && !action) {
      const file = url.searchParams.get('arquivo');
      return file === null ? { body: copies.manifest(id) } : { bytes: copies.piece(id, Number(file), Number(url.searchParams.get('de'))) };
    }
    if (request.method === 'POST' && what === 'copia' && !id) {
      return { body: { id: copies.start(await readJson()) } };
    }
    if (request.method === 'PUT' && what === 'copia' && id) {
      copies.receive(id, Number(url.searchParams.get('arquivo')), Number(url.searchParams.get('de')), await readBytes(request, MAX_PIECE));
      return { body: { ok: true } };
    }
    if (request.method === 'POST' && what === 'copia' && id && action === 'fim') {
      const saved = copies.finish(id);
      void copies.deliverPending();
      // The page on the computer shows what came in it as soon as Google is read over it.
      if (released() >= 2) void reading.run();
      return { body: { name: saved.name } };
    }
    return { status: 404, body: { error: 'Endereço desconhecido.' } };
  }

  return createServer(async (request, response) => {
    const packed = String(request.headers['accept-encoding']).includes('gzip');
    const give = (status: number, headers: Record<string, string>, bytes: Uint8Array | string, pack = false) => pack && packed
      ? response.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' }).end(gzipSync(bytes))
      : response.writeHead(status, headers).end(bytes);
    /** With `pack`, smaller on the way: the commitments of a few weeks are some megabytes. */
    const send = (status: number, body: unknown, pack?: boolean) => give(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    }, JSON.stringify(body), pack);
    if (!hosts.includes(request.headers.host ?? '') || !await isListed(request.headers['x-forwarded-for'])) {
      send(403, { error: 'Este aparelho não tem acesso ao Life.' });
      return;
    }
    const url = URL.parse(request.url ?? '/', 'http://life');
    if (!url) { send(404, { error: 'Endereço desconhecido.' }); return; }
    const file = request.method === 'GET' && web(url.pathname);
    if (file) { give(200, file.headers, file.bytes, true); return; }
    if (url.pathname.startsWith('/google')) {
      page(request, url).then(({ status = 200, html, location }) => location
        ? response.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }).end()
        : response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" }).end(html), error => {
        console.error(error);
        response.writeHead(500).end('O servidor do Life falhou.');
      });
      return;
    }
    answer(request, url).then(async result => {
      if ('by' in result) await result.by(response);
      else if ('bytes' in result) response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...result.headers }).end(result.bytes);
      else send(result.status ?? 200, result.body, /^\/api\/(vida|troca)/.test(url.pathname));
    }).catch((error: unknown) => {
      if (response.headersSent) { console.error(error); response.destroy(); return; }
      if (error instanceof CopyError) { send(400, { error: error.message }); return; }
      console.error(error);
      // Without words, who asked takes it for no answer at all: it asks again, or says that it does not know.
      if (error instanceof Unanswered) { send(503, {}); return; }
      send(500, { error: url.pathname.startsWith('/api/vida/') ? 'O servidor do Life falhou no meio desta mudança. Confira como ficou antes de tentar de novo.' : 'O servidor do Life falhou. Nada foi mudado no celular.' });
    });
  });
}
