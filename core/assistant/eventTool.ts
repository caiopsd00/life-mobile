import type { DateTime } from 'luxon';
import { z } from 'zod';
import {
  ActionValidation, categoryLabel, eventFields, invalidInputMessage, makeAction, operationLabel, scopeField, selectorFields, type AssistantAction,
} from './actions';
import type { ToolTrace } from './history';
import { freeTimeFields, searchFields } from './agendaRead';
import { batchSchemas, type BatchTool } from './batch';

/** The tools that change one record of the Life by name or date: they choose which occurrences of a series change. */
const singleTools = {
  edit_event: { operation: 'edit', schema: z.strictObject({ ...selectorFields, ...eventFields, recurrenceScope: scopeField }),
    description: 'Propõe alterar UMA ocorrência ou parte de uma série de compromissos (escopo this, following ou all). Em séries do Google, só this: título, data, horário, local, descrição, notificações, cor e status daquele dia. Informe sempre targetDay. Para mudar registros inteiros, inclusive vários, prefira update_events com os ids de search.' },
  delete_event: { operation: 'delete', schema: z.strictObject({ ...selectorFields, recurrenceScope: scopeField }),
    description: 'Propõe excluir UMA ocorrência ou parte de uma série (escopo this, following ou all). Em séries do Google, só this. Informe sempre targetDay. Para excluir registros inteiros, prefira delete_records com os ids de search.' },
} as const;
export type SingleTool = keyof typeof singleTools;

export const readTools = {
  list_calendars: { schema: z.strictObject({}),
    description: 'Lista as agendas (nome, origem, se recebe compromissos, se envia ao Google, preferencial, Fora do escritório) e os padrões do usuário para compromissos e despertadores novos. Somente leitura, sem aprovação.' },
  search: { schema: z.strictObject(searchFields),
    description: 'Busca compromissos e despertadores no Life por texto e por campos (período, agenda, horário, dia da semana, ligado, status, recorrência). Devolve ids, ocorrências e detalhes completos, em páginas (limit e offset). Somente leitura, sem aprovação. Use antes de editar ou excluir, e para responder perguntas sobre a agenda. Filtre pelo que a pergunta precisa em vez de listar tudo. withGuests e guestDomain filtram por participantes; o resultado traz só quantos são e de quais domínios, nunca os e-mails. Cada compromisso traz seus despertadores em alarms.' },
  free_time: { schema: z.strictObject(freeTimeFields),
    description: 'Encontra intervalos livres entre compromissos ocupados num período, dentro de um horário diário. Somente leitura. Peça só os dias de que precisa.' },
} as const;
export type ReadTool = keyof typeof readTools;

const writeDescriptions: Record<BatchTool, string> = {
  create_events: 'Propõe criar um ou vários compromissos, todos numa chamada, por exemplo a partir de um print ou de uma lista. Envie null nos campos desconhecidos; o Life completa com os padrões do usuário. outOfOffice true cria um Fora do escritório. Nada é salvo nem enviado ao Google sem aprovação no chat.',
  create_alarms: 'Propõe criar um ou vários despertadores avulsos, todos numa chamada, por exemplo copiando os de um print do app de relógio. Horário obrigatório; weekdays [] toca uma vez no próximo horário válido. Campos null usam os padrões do usuário. Exige aprovação no chat.',
  update_events: 'Propõe alterar campos de um ou vários compromissos pelos ids de search. Preencha só os campos que mudam; null preserva. Em séries, muda a série inteira. Em eventos do Google de agendas com envio, também título, local, descrição, data, horário e repetição, que mudam no Google Agenda junto com alertas e cor (a cor precisa ser uma das cores do Google); em séries do Google, só texto, alertas e preferências da série inteira (para um dia só, use edit_event). Em agendas Google sem envio, só alertas, status, cor e modalidade, que ficam no Life. alarms define a lista completa de despertadores de cada compromisso (antecedência, texto, som, vibração, soneca, toque), também em eventos do Google, porque ficam só no Life. Ao trocar um despertador avulso que lembra um compromisso pelo despertador do próprio compromisso, use copyFrom com o id do avulso e proponha na mesma resposta excluir o avulso com delete_records. Exige aprovação no chat.',
  update_alarms: 'Propõe alterar campos de um ou vários despertadores pelos ids de search: ligar, desligar, horário, dias, som, vibração, soneca, tempo de toque, aumento gradual, grupo e pausa. null preserva. Exige aprovação no chat.',
  delete_records: 'Propõe excluir registros inteiros (compromissos ou despertadores) pelos ids de search. Séries são excluídas inteiras. Não exclui eventos do Google; para um dia de uma série do Google, use delete_event. Exige aprovação no chat.',
};

// The provider requires every property of a strict schema, at every level; null represents an absent field.
// The Zod schemas validate the input again locally.
function strictParameters(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  const clean = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(clean);
    if (!node || typeof node !== 'object') return node;
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (['format', 'pattern', 'minimum', 'maximum', 'minLength', 'maxLength', 'maxItems', 'minItems', '$schema'].includes(key)) continue;
      result[key] = clean(value);
    }
    if (result.properties && typeof result.properties === 'object') {
      result.required = Object.keys(result.properties);
      result.additionalProperties = false;
    }
    return result;
  };
  const { properties = {} } = clean(json) as { properties?: Record<string, unknown> };
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

const offered: { name: string; description: string; schema: z.ZodType }[] = [
  ...Object.entries(readTools).map(([name, { schema, description }]) => ({ name, description, schema })),
  ...(Object.keys(batchSchemas) as BatchTool[]).map(name => ({ name, description: writeDescriptions[name], schema: batchSchemas[name] })),
  ...Object.entries(singleTools).map(([name, { schema, description }]) => ({ name, description, schema })),
];

/** The Life tools in the Chat Completions format that OpenRouter forwards to every provider. */
export const chatTools = offered.map(({ name, description, schema }) => ({
  type: 'function' as const, function: { name, description, strict: true, parameters: strictParameters(schema) },
}));

export type ToolKind = { name: string; type: 'read'; tool: ReadTool } | { name: string; type: 'batch'; tool: BatchTool } | { name: string; type: 'single'; tool: SingleTool };
export function toolKind(name: unknown): ToolKind | undefined {
  if (typeof name !== 'string') return;
  // Some models still prefix the old namespace, with a dot or an underscore.
  const bare = /^life[._]/.test(name) ? name.slice(5) : name;
  if (bare in readTools) return { name: bare, type: 'read', tool: bare as ReadTool };
  if (bare in batchSchemas) return { name: bare, type: 'batch', tool: bare as BatchTool };
  if (bare in singleTools) return { name: bare, type: 'single', tool: bare as SingleTool };
}

/** Reads what the model sent to a single-record tool; invalid data names the fields, so the model can correct them. */
function prepareAction(name: SingleTool, value: unknown, id: string, now: DateTime) {
  const { operation, schema } = singleTools[name];
  const parsed = schema.safeParse(value);
  if (parsed.success) return makeAction('event', operation, parsed.data, id, now);
  throw new ActionValidation(invalidInputMessage(parsed.error.issues), [], 'INVALID_INPUT');
}

export function previewTool(name: SingleTool, input: unknown, id: string, now: DateTime): { trace: ToolTrace; action?: AssistantAction } {
  const trace = (output: ToolTrace['output']): ToolTrace => ({ name: `life.${name}`, input, output });
  try {
    const action = prepareAction(name, input, id, now);
    return { trace: trace({ ok: true, message: `${operationLabel[action.operation]} ${categoryLabel[action.kind]}. Aguardando confirmação no Life.` }),
      action: { ...action, state: 'pending' } };
  } catch (error) {
    return { trace: trace(error instanceof ActionValidation
      ? { ok: false, code: error.code, message: error.message, ...(error.missing.length ? { missing: error.missing } : {}) }
      : { ok: false, code: 'TOOL_RUNTIME', message: 'O Life encontrou uma falha interna ao preparar a ação. Nenhum registro foi alterado. Tente novamente.' }) };
  }
}
