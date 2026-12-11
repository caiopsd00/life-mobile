import { tool } from '@langchain/core/tools';
import type { DateTime } from 'luxon';
import { z } from 'zod';
import { ActionValidation, alarmFields, categoryLabel, eventFields, makeAction, operationLabel, scopeField, selectorFields,
  type ActionSpec, type AssistantAction, type Category, type Operation } from './actions';
import type { ToolTrace } from './history';

const definitions = [
  { name: 'create_event', kind: 'event', operation: 'create', schema: z.strictObject(eventFields),
    description: 'Propõe um compromisso local. Envie null para dados desconhecidos. Título, data inicial e hora inicial são obrigatórios, exceto hora em dia inteiro. O Life calcula padrões e pede confirmação.' },
  { name: 'edit_event', kind: 'event', operation: 'edit', schema: z.strictObject({ ...selectorFields, ...eventFields, recurrenceScope: scopeField }),
    description: 'Propõe ajustar um compromisso existente. Use campos target* para localizar o original e preencha só os campos que o usuário deseja mudar. Para séries, informe o escopo se o usuário o indicou.' },
  { name: 'delete_event', kind: 'event', operation: 'delete', schema: z.strictObject({ ...selectorFields, recurrenceScope: scopeField }),
    description: 'Propõe excluir um compromisso local. Informe nome ou data do original. Para recorrência, informe o escopo se o usuário o indicou.' },
  { name: 'view_event', kind: 'event', operation: 'view', schema: z.strictObject(selectorFields),
    description: 'Propõe mostrar compromissos no próprio Life, por nome, data ou período de até 31 dias. A consulta ocorre somente depois da confirmação.' },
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

// The provider requires every property in a strict function schema; null
// represents an absent field. The LangChain/Zod schema validates the input again locally.
export const responseTools = [{
  type: 'namespace', name: 'life', description: 'Propostas de compromisso e despertador que exigem confirmação local.',
  tools: registry.map(({ validator: { name, description, schema } }) => {
    const { properties } = z.toJSONSchema(schema, { io: 'input' });
    const supported = JSON.parse(JSON.stringify(properties, (key, value) =>
      ['format', 'pattern', 'minimum', 'maximum', 'minLength', 'maxLength', 'maxItems'].includes(key) ? undefined : value));
    return { type: 'function', name, description, strict: true,
      parameters: { type: 'object', properties: supported, required: Object.keys(supported), additionalProperties: false } };
  }),
}];

export const toolName = (name: unknown) => typeof name === 'string'
  ? registry.find(item => name === item.name || name === `life.${item.name}`)?.name : undefined;

export async function prepareToolAction(name: string, value: unknown, id: string, now: DateTime): Promise<ActionSpec> {
  const registered = registry.find(item => item.name === name);
  if (!registered) throw new ActionValidation('Esta ferramenta não está disponível no Life.');
  const parsed = registered.validator.schema.safeParse(value);
  if (!parsed.success) {
    const fieldNames = parsed.error.issues.flatMap(issue => issue.path.length ? [String(issue.path[0])] : []);
    const fields = [...new Set(fieldNames)].slice(0, 4);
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
