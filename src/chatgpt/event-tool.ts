import { tool } from '@langchain/core/tools';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { freshEntry, isDay, validateEntry, type Entry } from '../model';

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const badEvent = 'Confirme uma data e um horário válidos para criar o evento.';
const date = z.string().refine(isDay, 'Data inválida.');
const time = z.string().regex(clock).nullable();
const eventSchema = z.strictObject({
  title: z.string().trim().min(1).max(140),
  startDay: date,
  endDay: date,
  startTime: time,
  endTime: time,
  allDay: z.boolean(),
  location: z.string().trim().max(200).nullable(),
  description: z.string().trim().max(600).nullable(),
}).superRefine((e, ctx) => {
  if (e.endDay < e.startDay || (e.allDay ? e.startTime !== null || e.endTime !== null : e.startTime === null || e.endTime === null)) {
    ctx.addIssue({ code: 'custom', message: badEvent });
  }
});

const description = 'Propõe a criação de um único evento local. O Life só salvará após confirmação. Não é possível editar, excluir, pesquisar ou programar lembretes por esta ferramenta.';
const eventTool = tool((value) => eventSchema.parse(value), { name: 'create_event', description, schema: eventSchema });

export const responseTools = [{
  type: 'namespace', name: 'life', description: 'Criação de evento local na agenda do Life.', tools: [{
    type: 'function', name: eventTool.name, description: eventTool.description, strict: true,
    parameters: { type: 'object', additionalProperties: false, properties: {
      title: { type: 'string', description: 'Título do evento.' },
      startDay: { type: 'string', description: 'Data inicial no formato AAAA-MM-DD.' },
      endDay: { type: 'string', description: 'Data final no formato AAAA-MM-DD. Para dia inteiro, último dia incluído.' },
      startTime: { type: ['string', 'null'], description: 'Hora inicial HH:mm, ou null para dia inteiro.' },
      endTime: { type: ['string', 'null'], description: 'Hora final HH:mm, ou null para dia inteiro.' },
      allDay: { type: 'boolean', description: 'Verdadeiro apenas para evento de dia inteiro solicitado.' },
      location: { type: ['string', 'null'], description: 'Local informado ou null.' },
      description: { type: ['string', 'null'], description: 'Descrição informada ou null.' },
    }, required: Object.keys(eventSchema.shape) },
  }],
}];

type Context = { id: string; calendarId: string; zone: string };
export type AssistantResult = { draft: Entry; reply?: never } | { reply: string; draft?: never };

export async function interpretResponse(output: unknown[], context: Context): Promise<AssistantResult> {
  const items = output.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object');
  const calls = items.filter(item => item.type === 'function_call' || String(item.type).endsWith('_call'));
  if (!calls.length) {
    const texts = items.flatMap(item => item.type === 'message' && Array.isArray(item.content) ? item.content : [])
      .flatMap(part => part?.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []);
    return { reply: texts.join('\n').trim().slice(0, 400) || 'Informe o título, a data e o horário de um evento para continuar.' };
  }
  const [call] = calls;
  const name = call.name;
  if (calls.length !== 1 || call.type !== 'function_call' || (call.namespace != null && call.namespace !== 'life') ||
    (name !== eventTool.name && name !== `life.${eventTool.name}`) || (call.status != null && call.status !== 'completed') ||
    typeof call.arguments !== 'string' || call.arguments.length > 8192) throw new Error('O assistente só pode propor um evento por vez. Nada foi salvo.');

  let data: z.infer<typeof eventSchema>;
  try { data = eventSchema.parse(await eventTool.invoke(eventSchema.parse(JSON.parse(call.arguments)))); }
  catch { throw new Error(badEvent); }
  const e: Entry = {
    ...freshEntry(context.id, context.calendarId, data.startDay), title: data.title,
    startDay: data.startDay, endDay: data.endDay, startTime: data.startTime ?? '00:00', endTime: data.endTime ?? '00:00',
    zone: context.zone, allDay: data.allDay, location: data.location ?? '', description: data.description ?? '', mode: 'silent', offsets: [],
  };
  const invalid = validateEntry(e);
  if (invalid) throw new Error(invalid);
  if (!e.allDay) {
    for (const [d, t] of [[e.startDay, e.startTime], [e.endDay, e.endTime]]) {
      if (DateTime.fromISO(`${d}T${t}`, { zone: context.zone }).toFormat("yyyy-MM-dd'T'HH:mm") !== `${d}T${t}`) throw new Error(badEvent);
    }
  }
  return { draft: e };
}
