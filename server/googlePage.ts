import { moment } from './phases.ts';
import type { Reading } from './reading.ts';
import { testAgendaNames } from './testAgenda.ts';
import type { WritingTest } from './writingTest.ts';

const safe = (text: string) => text.replace(/[&<>"']/g, letter => `&#${letter.charCodeAt(0)};`);

/** An account and what can be done about it: give the access or, once given, give it again before it ends. */
const row = (path: string, give: string, { email, connected, until }: Reading['accounts'][number]) => `<form method="post" action="${path}"><input type="hidden" name="email" value="${safe(email)}">
${connected ? `<p>✓&nbsp;${safe(email)}${until ? `<br><small>Vale até ${moment(until)}</small>` : ''}</p><button class="again" aria-label="Renovar ${safe(email)}">Renovar</button>` : `<button>${give} ${safe(email)}</button>`}</form>`;

/** The page where the user gives the server its own access to Google. The key is typed here and never shown again. */
export function googlePage({ hasClient, accounts, test, writers, redirect, message }: { hasClient: boolean; accounts: Reading['accounts']; test?: WritingTest; writers?: Reading['accounts']; redirect: string; message?: string }) {
  const reading = `<h2>Ler as suas agendas</h2><p>Só leitura: com esta permissão, o próprio Google recusa qualquer mudança nas suas agendas.</p>
${accounts.map(account => row('/google/conectar', 'Conectar', account)).join('')}`;
  const testing = test?.email ? `<h2>Agendas de teste</h2><p>Esta permissão só alcança duas agendas novas, “${testAgendaNames.join('” e “')}”. O próprio Google não deixa o servidor ver nem mudar as suas por ela.</p>
${row('/google/teste', 'Autorizar', { email: test.email, connected: test.allowed })}` : '';
  const writing = writers ? `<h2>Mudar os seus compromissos</h2><p>Com esta permissão, o servidor cria, muda e exclui compromissos no Google, como o celular já faz. Ele só mexe nas agendas que você passar para ele, no Life do celular.</p>
${writers.map(account => row('/google/escrever', 'Permitir', account)).join('')}` : '';
  const all = accounts.length && accounts.every(account => account.connected) && (writers ? writers.every(account => account.connected) : !test?.email || test.allowed);
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Life · Google</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:0 auto;padding:20px}input,button{font:inherit;width:100%;box-sizing:border-box;min-height:48px;border-radius:12px;border:1px solid #8886;padding:0 14px;margin:6px 0 12px}button{background:#cae211;color:#151719;font-weight:700;border:0}form:has(.again){display:flex;align-items:center;gap:12px;margin:12px 0}form:has(.again) p{flex:1;min-width:0;margin:0;overflow-wrap:anywhere}.again{width:auto;margin:0;background:none;color:inherit;border:1px solid #8886}code{word-break:break-all;user-select:all}.note{padding:12px;border-radius:12px;border:1px solid #8886}summary{min-height:44px}</style>
<h1>Google no servidor</h1>
${message ? `<p class="note" role="status">${safe(message)}</p>` : ''}
${hasClient ? [writing, ...(test?.allowed || writers ? [reading, testing] : [testing, reading])].join('') : ''}
${hasClient && all && !message ? '<p class="note">Tudo conectado. Pode voltar ao Life.</p>' : ''}
<details ${hasClient ? '' : 'open'}><summary>${hasClient ? 'Trocar o acesso do Google' : 'Cadastrar o acesso do Google'}</summary>
<p>No cliente do tipo “Aplicativo da Web”, use este endereço em “URIs de redirecionamento autorizados”:</p><p><code>${safe(redirect)}</code></p>
<form method="post" action="/google/cliente" autocomplete="off"><label>ID do cliente<input name="id" required autocapitalize="none" spellcheck="false"></label><label>Chave secreta do cliente<input name="secret" type="password" required autocomplete="off"></label><button>Salvar</button></form></details></html>`;
}
