import type { Reading } from './reading.ts';

const safe = (text: string) => text.replace(/[&<>"']/g, letter => `&#${letter.charCodeAt(0)};`);

/** The page where the user gives the server its own access to Google. The key is typed here and never shown again. */
export function googlePage({ hasClient, accounts, redirect, message }: { hasClient: boolean; accounts: Reading['accounts']; redirect: string; message?: string }) {
  const pending = accounts.filter(account => !account.connected);
  return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Life · Google</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:0 auto;padding:20px}input,button{font:inherit;width:100%;box-sizing:border-box;min-height:48px;border-radius:12px;border:1px solid #8886;padding:0 14px;margin:6px 0 12px}button{background:#cae211;color:#151719;font-weight:700;border:0}code{word-break:break-all;user-select:all}.note{padding:12px;border-radius:12px;border:1px solid #8886}summary{min-height:44px}</style>
<h1>Google no servidor</h1><p>Só leitura: com esta permissão, o próprio Google recusa qualquer mudança nas suas agendas.</p>
${message ? `<p class="note" role="status">${safe(message)}</p>` : ''}
${hasClient ? `<h2>Contas</h2>${accounts.map(({ email, connected }) => connected ? `<p>✓ ${safe(email)}</p>` : `<form method="post" action="/google/conectar"><input type="hidden" name="email" value="${safe(email)}"><button>Conectar ${safe(email)}</button></form>`).join('')}
${accounts.length && !pending.length ? '<p class="note">Tudo conectado. Pode voltar ao Life.</p>' : ''}` : ''}
<details ${hasClient ? '' : 'open'}><summary>${hasClient ? 'Trocar o acesso do Google' : 'Cadastrar o acesso do Google'}</summary>
<p>No cliente do tipo “Aplicativo da Web”, use este endereço em “URIs de redirecionamento autorizados”:</p><p><code>${safe(redirect)}</code></p>
<form method="post" action="/google/cliente" autocomplete="off"><label>ID do cliente<input name="id" required autocapitalize="none" spellcheck="false"></label><label>Chave secreta do cliente<input name="secret" type="password" required autocomplete="off"></label><button>Salvar</button></form></details></html>`;
}
