import type { ModelOption } from './models';

const decimal = (value: number, digits: number) => value.toFixed(digits).replace('.', ',');
/** Small amounts keep four decimals, so a cent fraction is still visible. */
export function formatCost(usd: number) {
  return `US$ ${decimal(usd, usd > 0 && usd < 0.1 ? 4 : 2)}`;
}
/** Input / output price per million tokens, for the price column of the model list. */
export function formatRate(model: Pick<ModelOption, 'input' | 'output'>) {
  const million = (value: number) => decimal(value * 1_000_000, value * 1_000_000 < 1 ? 3 : 2);
  return !model.input && !model.output ? 'Grátis' : `${million(model.input)} / ${million(model.output)}`;
}
/** Price per million tokens, input and output. */
export function formatPrice(model: Pick<ModelOption, 'input' | 'output'>) {
  if (!model.input && !model.output) return 'Grátis, com limite de uso';
  return `US$ ${formatRate(model)} por milhão`;
}
