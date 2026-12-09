import { fetch } from 'expo/fetch';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { interpretResponse, responseTools } from './event-tool';
import { getAccess, resource } from './session';
import { readCompletedResponse } from './stream';

const catalog = z.object({ models: z.array(z.object({ slug: z.string(), visibility: z.string() })) });

async function modelFor(access: string, signal: AbortSignal) {
  const r = await fetch(`${resource}/models`, { headers: { Authorization: `Bearer ${access}` }, redirect: 'error', signal });
  if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'A sessão não tem acesso à franquia do ChatGPT. Reconecte sua conta.' : 'Não consegui consultar os modelos da sua assinatura.');
  const parsed = catalog.safeParse(await r.json());
  const available = parsed.success ? parsed.data.models.filter(m => m.visibility === 'list').map(m => m.slug) : [];
  const preferred = ['gpt-5.6-terra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-5.6-sol', 'gpt-5.5'];
  const model = preferred.find(m => available.includes(m)) ?? available.find(m => /^gpt-[56](?:\.\d+)?(?:-[a-z0-9]+)*$/.test(m) && !/codex|voice|audio|realtime|image|search|live|pro/.test(m));
  if (!model) throw new Error('Nenhum modelo de texto elegível foi encontrado para sua conta.');
  return model;
}

export async function requestEvent(profile: string, prompt: string, id: string, calendarId: string, signal: AbortSignal) {
  const access = await getAccess(profile, signal);
  const model = await modelFor(access, signal);
  const tz = DateTime.local().zoneName;
  const r = await fetch(`${resource}/responses`, {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({
      model, store: false, stream: true, parallel_tool_calls: false, tools: responseTools,
      instructions: [
        'Você é o assistente de criação de um único evento no Life. Responda em português do Brasil.',
        `Data e hora locais: ${DateTime.local().toISO()}. Fuso: ${tz}. Use esse fuso para interpretar datas relativas.`,
        'Se o pedido não for criar um evento, explique o limite. Não afirme que salvou o evento. Não invente uma data, local ou descrição.',
        'Se faltar título, data ou hora inicial, peça a informação. Só aceite sem horário quando for explicitamente de dia inteiro.',
        'Se não informarem duração ou término, use uma hora. Para um evento de dia inteiro sem término, repita a data inicial. Nunca solicite mais de um evento por vez.',
        'Não execute outras ações: não há busca na agenda, verificação de conflitos, edição, exclusão, alarmes ou convites.',
      ].join(' '),
      input: [{ role: 'user', content: prompt }],
    }),
  });
  if (r.status === 429) throw new Error('O ChatGPT limitou o uso neste momento. Confira a franquia ou tente mais tarde. Não há cobrança alternativa.');
  if (r.status === 401 || r.status === 403) throw new Error('A autorização não permite usar o ChatGPT. Reconecte sua conta.');
  if (!r.ok || !r.body) throw new Error('Não foi possível gerar a proposta com o ChatGPT. Nada foi salvo.');
  return interpretResponse(await readCompletedResponse(r.body), { id, calendarId, zone: tz });
}
