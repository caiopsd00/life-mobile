import { tool } from '@langchain/core/tools';
import type { DateTime } from 'luxon';
import { z } from 'zod';
import { ActionValidation, alarmFields, categoryLabel, eventFields, makeAction, operationLabel, scopeField, selectorFields,
  type ActionSpec, type AssistantAction, type Category, type Operation } from './actions';
import type { ToolTrace } from './history';
import { freeTimeFields, searchFields } from './agenda-read';
import { batchSchemas, type BatchTool } from './batch';

const definitions = [
  { name: 'create_event', kind: 'event', operation: 'create', schema: z.strictObject(eventFields),
    description: 'Propõe um compromisso local. Envie null para dados desconhecidos. Título, data inicial e hora inicial são obrigatórios, exceto hora em dia inteiro. O Life calcula padrões e pede confirmação.' },
  { name: 'edit_event', kind: 'event', operation: 'edit', schema: z.strictObject({ ...selectorFields, ...eventFields, recurrenceScope: scopeField }),
    description: 'Propõe ajustar um compromisso existente. Use campos target* para localizar o original e preencha só os campos que o usuário deseja mudar. Para séries, informe o escopo se o usuário o indicou.' },
  { name: 'delete_event', kind: 'event', operation: 'delete', schema: z.strictObject({ ...selectorFields, recurrenceScope: scopeField }),
    description: 'Propõe excluir um compromisso local. Informe nome ou data do original. Para recorrência, informe o escopo se o usuário o indicou.' },
  { name: 'view_event', kind: 'event', operation: 'view', schema: z.strictObject(selectorFields),
    description: 'Propõe mostrar compromissos no próprio Life, por nome, data ou período. A consulta ocorre somente depois da confirmação.' },
  { name: 'create_alarm', kind: 'alarm', operation: 'create', schema: z.strictObject(alarmFields),
    description: 'Propõe um despertador avulso. Horário obrigatório. Sem data específica, use o próximo horário válido. Informe dias ISO se o usuário pedir repetição.' },
  { name: 'edit_alarm', kind: 'alarm', operation: 'edit', schema: z.strictObject({ ...selectorFields, ...alarmFields }),
    description: 'Propõe alterar um despertador avulso, inclusive ativar, desativar ou mudar dia e horário. Use targetTitle ou targetDay para identificar o original.' },
  { name: 'delete_alarm', kind: 'alarm', operation: 'delete', schema: z.strictObject(selectorFields),
    description: 'Propõe excluir um despertador avulso. Informe seu nome ou data. A exclusão exige confirmação no Life.' },
  { name: 'view_alarm', kind: 'alarm', operation: 'view', schema: z.strictObject(selectorFields),
    description: 'Propõe mostrar despertadores avulsos no próprio Life. Os filtros são opcionais. A consulta exige confirmação no Life.' },
] as const satisfies readonly { name: string; kind: Category; operation: Operation; schema: z.ZodType; description: string }[];

const registry = definitions.map(definition => ({
  ...definition,
  validator: tool((value) => value, { name: definition.name, description: definition.description, schema: definition.schema }),
}));

/** Single-record tools still offered: they choose which occurrences of a series change. */
const singleTools = ['edit_event', 'delete_event'] as const;
const singleDescriptions: Record<(typeof singleTools)[number], string> = {
  edit_event: 'Propõe alterar UMA ocorrência ou parte de uma série de compromissos (escopo this, following ou all). Para mudar registros inteiros, inclusive vários, prefira update_events com os ids de search.',
  delete_event: 'Propõe excluir UMA ocorrência ou parte de uma série (escopo this, following ou all). Para excluir registros inteiros, prefira delete_records com os ids de search.',
};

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
  update_events: 'Propõe alterar campos de um ou vários compromissos pelos ids de search. Preencha só os campos que mudam; null preserva. Em séries, muda a série inteira. Em eventos do Google de agendas com envio, também título, local, descrição, data, horário e repetição, que mudam no Google Agenda junto com alertas e cor (a cor precisa ser uma das cores do Google); em séries do Google, só texto, alertas e preferências. Em agendas Google sem envio, só alertas, status, cor e modalidade, que ficam no Life. alarms define a lista completa de despertadores de cada compromisso (antecedência, texto, som, vibração, soneca, toque), também em eventos do Google, porque ficam só no Life. Ao trocar um despertador avulso que lembra um compromisso pelo despertador do próprio compromisso, use copyFrom com o id do avulso e proponha na mesma resposta excluir o avulso com delete_records. Exige aprovação no chat.',
  update_alarms: 'Propõe alterar campos de um ou vários despertadores pelos ids de search: ligar, desligar, horário, dias, som, vibração, soneca, tempo de toque, aumento gradual, grupo e pausa. null preserva. Exige aprovação no chat.',
  delete_records: 'Propõe excluir registros inteiros (compromissos ou despertadores) pelos ids de search. Séries são excluídas inteiras. Eventos do Google não podem ser excluídos pelo Life. Exige aprovação no chat.',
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

const offered = [
  ...Object.entries(readTools).map(([name, { schema, description }]) => ({ name, description, schema })),
  ...(Object.keys(batchSchemas) as BatchTool[]).map(name => ({ name, description: writeDescriptions[name], schema: batchSchemas[name] as z.ZodType })),
  ...singleTools.map(name => ({ name, description: singleDescriptions[name], schema: registry.find(item => item.name === name)!.validator.schema as z.ZodType })),
];

/** The Life tools in the Chat Completions format that OpenRouter forwards to every provider. */
export const chatTools = offered.map(({ name, description, schema }) => ({
  type: 'function' as const, function: { name, description, strict: true, parameters: strictParameters(schema) },
}));

export type ToolKind = { name: string; type: 'read'; tool: ReadTool } | { name: string; type: 'batch'; tool: BatchTool } | { name: string; type: 'single'; tool: string };
export function toolKind(name: unknown): ToolKind | undefined {
  if (typeof name !== 'string') return;
  // Some models still prefix the old namespace, with a dot or an underscore.
  const bare = /^life[._]/.test(name) ? name.slice(5) : name;
  if (bare in readTools) return { name: bare, type: 'read', tool: bare as ReadTool };
  if (bare in batchSchemas) return { name: bare, type: 'batch', tool: bare as BatchTool };
  if ((singleTools as readonly string[]).includes(bare)) return { name: bare, type: 'single', tool: bare };
}

export async function prepareToolAction(name: string, value: unknown, id: string, now: DateTime): Promise<ActionSpec> {
  const registered = registry.find(item => item.name === name);
  if (!registered) throw new ActionValidation('Esta ferramenta não está disponível no Life.');
  const parsed = registered.validator.schema.safeParse(value);
  if (!parsed.success) {
    const fieldNames = parsed.error.issues.flatMap(issue => issue.path.length ? [String(issue.path[0])] : []);
    const fields = [...new Set(fieldNames)];
    throw new ActionValidation(fields.length ? `A ferramenta recebeu valores inválidos nos campos: ${fields.join(', ')}.` :
      'A ferramenta recebeu dados fora do formato esperado. Reformule o pedido e tente novamente.', [], 'INVALID_INPUT');
  }
  // The registered callback used to return its input unchanged. Invoke() also
  // bootstraps LangSmith, which assumes navigator.userAgent exists on Android.
  return makeAction(registered.kind, registered.operation, parsed.data as Record<string, unknown>, id, now);
}

export async function previewTool(name: string, input: unknown, id: string, now: DateTime): Promise<{ trace: ToolTrace; action?: AssistantAction }> {
  let output: ToolTrace['output'];
  try {
    const action = await prepareToolAction(name, input, id, now);
    output = { ok: true, message: `${operationLabel[action.operation]} ${categoryLabel[action.kind]}. Aguardando confirmação no Life.` };
    if (action.entry) {
      const { title, startDay, endDay, startTime, endTime, allDay } = action.entry;
      output.event = { title, startDay, endDay, startTime, endTime, allDay };
    }
    return { trace: { name: `life.${name}`, input, output }, action: { ...action, state: 'pending' } };
  } catch (error) {
    output = error instanceof ActionValidation
      ? { ok: false, code: error.code, message: error.message, ...(error.missing.length ? { missing: error.missing } : {}) }
      : { ok: false, code: 'TOOL_RUNTIME', message: 'O Life encontrou uma falha interna ao preparar a ação. Nenhum registro foi alterado. Tente novamente.' };
    return { trace: { name: `life.${name}`, input, output } };
  }
}
