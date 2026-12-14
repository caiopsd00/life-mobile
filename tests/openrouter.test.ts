import { beforeEach, expect, it, vi } from 'vitest';
import { fitEffort, formatCost, formatPrice, formatRate, parseCatalog, providerModels, saveApiKey } from '../src/chatgpt/openrouter';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), setItem: vi.fn() }));
vi.mock('expo/fetch', () => ({ fetch: mocks.fetch }));
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6, setItemAsync: mocks.setItem }));

const key = 'sk-or-v1-0123456789abcdef0123456789';
beforeEach(() => vi.resetAllMocks());

it('lista só modelos com ferramentas e texto, do mais novo ao mais antigo, com preço e níveis de raciocínio em ordem', () => {
  const models = parseCatalog({ data: [
    { id: 'meta-llama/llama-4-scout', name: 'Meta: Llama 4 Scout', created: 100, supported_parameters: ['tools'], pricing: { prompt: '0.0000001', completion: '0.0000003' } },
    { id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5', created: 300, supported_parameters: ['tools', 'reasoning'],
      architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
      pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001' },
      reasoning: { supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'turbo'], default_effort: 'high' } },
    { id: 'qwen/qwen3.5-9b', name: 'Qwen 3.5 9B', created: 200, supported_parameters: ['tools', 'reasoning'], pricing: { prompt: '0.000000085', completion: '0.000000125' } },
    { id: 'anthropic/claude-sonnet-5.5:batch', supported_parameters: ['tools'], pricing: { prompt: '0.000001', completion: '0.000005' } },
    { id: 'openrouter/auto', supported_parameters: ['tools'], pricing: { prompt: '-1', completion: '-1' } },
    { id: 'old/no-tools', supported_parameters: ['max_tokens'], pricing: { prompt: '0', completion: '0' } },
    { id: 'image/only', supported_parameters: ['tools'], architecture: { output_modalities: ['image'] }, pricing: { prompt: '0', completion: '0' } },
  ] });
  expect(models).toEqual([
    { id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5', input: 0.000002, output: 0.00001, cacheRead: 0.0000001,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high', images: true, files: false, created: 300 },
    { id: 'qwen/qwen3.5-9b', name: 'Qwen 3.5 9B', input: 0.000000085, output: 0.000000125, cacheRead: null,
      efforts: ['low', 'medium', 'high'], defaultEffort: null, images: false, files: false, created: 200 },
    { id: 'meta-llama/llama-4-scout', name: 'Meta: Llama 4 Scout', input: 0.0000001, output: 0.0000003, cacheRead: null,
      efforts: [], defaultEffort: null, images: false, files: false, created: 100 },
  ]);
  // Each company tab lists only its own models.
  expect(providerModels(models, 'meta-llama').map(model => model.id)).toEqual(['meta-llama/llama-4-scout']);
  expect(providerModels(models, 'openai')).toEqual([]);
  expect(() => parseCatalog({})).toThrow(/formato inesperado/);
});

it('ajusta o nível ao que o modelo aceita', () => {
  const model = { efforts: ['low', 'medium', 'high'] as const, defaultEffort: 'medium' as const };
  expect(fitEffort({ ...model, efforts: [...model.efforts] }, 'high')).toBe('high');
  expect(fitEffort({ ...model, efforts: [...model.efforts] }, 'max')).toBe('high');
  expect(fitEffort({ ...model, efforts: [...model.efforts] }, null)).toBe('medium');
  expect(fitEffort({ efforts: [], defaultEffort: null }, 'high')).toBeNull();
});

it('mostra centavos de centavo nos custos pequenos e o preço por milhão de tokens', () => {
  expect(formatCost(0.00312)).toBe('US$ 0,0031');
  expect(formatCost(1.5)).toBe('US$ 1,50');
  expect(formatCost(0)).toBe('US$ 0,00');
  expect(formatPrice({ input: 0.000002, output: 0.00001 })).toBe('US$ 2,00 / 10,00 por milhão');
  expect(formatPrice({ input: 0.0000001, output: 0.0000005 })).toBe('US$ 0,100 / 0,500 por milhão');
  expect(formatPrice({ input: 0, output: 0 })).toBe('Grátis, com limite de uso');
  // The price column of the model list: input / output per million tokens.
  expect(formatRate({ input: 0.000002, output: 0.00001 })).toBe('2,00 / 10,00');
  expect(formatRate({ input: 0, output: 0 })).toBe('Grátis');
});

it('confere a chave no OpenRouter antes de guardá-la e recusa chave inválida', async () => {
  await expect(saveApiKey('perfil', 'sk-proj-abc')).rejects.toThrow(/começa com sk-or-/);
  mocks.fetch.mockResolvedValueOnce(Response.json({ error: { message: 'No auth' } }, { status: 401 }));
  await expect(saveApiKey('perfil', key)).rejects.toThrow(/recusou a chave/);
  expect(mocks.setItem).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValueOnce(Response.json({ data: { label: 'Life', usage: 1.25, limit: 10, limit_remaining: 8.75 } }));
  await expect(saveApiKey('perfil', ` ${key} `)).resolves.toEqual({ label: 'Life', usage: 1.25, limit: 10, remaining: 8.75 });
  expect(mocks.fetch).toHaveBeenLastCalledWith('https://openrouter.ai/api/v1/key', expect.objectContaining({ headers: { Authorization: `Bearer ${key}` } }));
  expect(mocks.setItem).toHaveBeenCalledWith('life.openrouter.key.perfil', key, { keychainAccessible: 6 });
});
