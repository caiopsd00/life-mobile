/**
 * What a lookup sends back to the model, following the NexAtlas orchestrator: a result that fits goes
 * whole; a larger one goes as a page of whole items, never a cut value, with how to ask for the rest.
 */
const maxToolOutputChars = 90_000;

const collectionKeys = ['results', 'days', 'calendars', 'items'];

export type PageGuidance = (returned: number, total: number, items: unknown[]) => string;

export function reduceToolOutput(output: Record<string, unknown>, guidance: PageGuidance, maxChars = maxToolOutputChars) {
  const full = JSON.stringify(output);
  if (full.length <= maxChars) return full;
  const key = collectionKeys.find(name => Array.isArray(output[name]) && (output[name] as unknown[]).length > 0);
  if (!key) return full;
  const items = output[key] as unknown[];
  let size = 0;
  let returned = 0;
  for (const item of items) {
    size += JSON.stringify(item).length;
    returned += 1;
    if (size >= maxChars) break;
  }
  if (returned >= items.length) return full;
  const page = items.slice(0, returned);
  // The page says how to go on from what fits; how to go on from the whole result would skip the rest.
  const { nextOffset: _next, note: _note, ...rest } = output;
  return JSON.stringify({ ...rest, [key]: page, page: { returned, total: items.length, complete: false, guidance: guidance(returned, items.length, page) } });
}
