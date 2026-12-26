import { device } from '../device';
import { openRouterUrl } from './openrouter';

/** The models OpenRouter offers: which ones the Assistant can use, their prices and reasoning levels. */

export const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof efforts)[number];
export const effortLabel: Record<Effort, string> = {
  none: 'Sem raciocínio', minimal: 'Mínimo', low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Muito alto', max: 'Máximo',
};

export type ModelOption = {
  id: string; name: string; input: number; output: number; cacheRead: number | null;
  efforts: Effort[]; defaultEffort: Effort | null; images: boolean; files: boolean; created: number;
};

/** Companies whose whole tool-capable lineup the picker lists, each in its own tab. */
export const providers = [
  { id: 'anthropic', label: 'Anthropic' }, { id: 'openai', label: 'OpenAI' },
  { id: 'google', label: 'Google' }, { id: 'meta-llama', label: 'Meta' },
] as const;
export type Provider = typeof providers[number]['id'];
/** Every model of one company, newest first. */
export const providerModels = (models: ModelOption[], provider: Provider) => models.filter(model => model.id.startsWith(`${provider}/`));

/** Models offered first: tested with the Life tools, from the strongest to the cheapest. */
export const featuredModels = [
  'anthropic/claude-opus-5.5', 'anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-sol', 'google/gemini-3.8-flash',
  'anthropic/claude-haiku-5.5', 'deepseek/deepseek-v4.1-flash',
];

/** The model name without the provider, for the chat header and each answer. */
export const shortModel = (id: string) => id.slice(id.indexOf('/') + 1);

const price = (value: unknown) => {
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isFinite(number) ? number : NaN;
};
const isEffort = (value: unknown): value is Effort => (efforts as readonly unknown[]).includes(value);

/** Keeps the models that can call tools and answer in text, with their prices per token and reasoning levels. */
export function parseCatalog(payload: unknown): ModelOption[] {
  const list = (payload as { data?: unknown })?.data;
  if (!Array.isArray(list)) throw new Error('O OpenRouter respondeu num formato inesperado ao listar os modelos.');
  const models: ModelOption[] = [];
  for (const item of list as Record<string, unknown>[]) {
    if (!item || typeof item.id !== 'string' || item.id.includes(':batch')) continue;
    const parameters = Array.isArray(item.supported_parameters) ? item.supported_parameters as unknown[] : [];
    if (!parameters.includes('tools')) continue;
    const architecture = (item.architecture ?? {}) as { input_modalities?: unknown[]; output_modalities?: unknown[] };
    if (Array.isArray(architecture.output_modalities) && !architecture.output_modalities.includes('text')) continue;
    const pricing = (item.pricing ?? {}) as Record<string, unknown>;
    const input = price(pricing.prompt);
    const output = price(pricing.completion);
    // Routers carry -1 and their real price is only known after the answer.
    if (!(input >= 0) || !(output >= 0)) continue;
    const cacheRead = price(pricing.input_cache_read);
    const reasoning = (item.reasoning ?? null) as { supported_efforts?: unknown[]; default_effort?: unknown } | null;
    const listed = Array.isArray(reasoning?.supported_efforts) ? reasoning.supported_efforts.filter(isEffort) : [];
    const offered = listed.length ? listed : parameters.includes('reasoning') ? ['low', 'medium', 'high'] as Effort[] : [];
    const modalities = Array.isArray(architecture.input_modalities) ? architecture.input_modalities : [];
    models.push({
      id: item.id, name: typeof item.name === 'string' && item.name ? item.name : item.id, input, output,
      cacheRead: cacheRead >= 0 ? cacheRead : null,
      efforts: efforts.filter(effort => offered.includes(effort)),
      defaultEffort: isEffort(reasoning?.default_effort) ? reasoning.default_effort : null,
      images: modalities.includes('image'), files: modalities.includes('file'),
      created: typeof item.created === 'number' ? item.created : 0,
    });
  }
  return models.sort((a, b) => b.created - a.created || a.name.localeCompare(b.name));
}

let catalog: { at: number; models: Promise<ModelOption[]> } | undefined;
const catalogLifetime = 60 * 60_000;

/** The public model list, read again after an hour. It needs no key. */
export function loadCatalog(refresh = false) {
  if (!refresh && catalog && Date.now() - catalog.at < catalogLifetime) return catalog.models;
  const models = (async () => {
    let response: Response;
    try { response = await device.fetch(`${openRouterUrl}/models?supported_parameters=tools`, { redirect: 'error' }); }
    catch { throw new Error('Não consegui baixar a lista de modelos do OpenRouter. Verifique a internet.'); }
    if (!response.ok) throw new Error('O OpenRouter não devolveu a lista de modelos. Tente de novo em instantes.');
    return parseCatalog(await response.json().catch(() => undefined));
  })();
  catalog = { at: Date.now(), models };
  models.catch(() => { if (catalog?.models === models) catalog = undefined; });
  return models;
}

/** The level the model accepts closest to the one wanted, or none when it has no reasoning levels. */
export function fitEffort(model: Pick<ModelOption, 'efforts' | 'defaultEffort'>, wanted: Effort | null): Effort | null {
  if (!model.efforts.length) return null;
  if (wanted && model.efforts.includes(wanted)) return wanted;
  if (!wanted) return model.defaultEffort && model.efforts.includes(model.defaultEffort) ? model.defaultEffort : null;
  const rank = efforts.indexOf(wanted);
  return [...model.efforts].sort((a, b) => Math.abs(efforts.indexOf(a) - rank) - Math.abs(efforts.indexOf(b) - rank))[0];
}
