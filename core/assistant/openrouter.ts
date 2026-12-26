import { device } from '../device';
import { openRouterUrl } from '../protocol/openRouterPassage';

/**
 * The assistant talks to OpenRouter with the user's own API key: the phone's stays in its secure storage, and the computer's in the
 * Life's server. The model, the reasoning level and the zero-retention requirement are the user's choices.
 */
export { openRouterUrl };
/** Conversations are kept per Life profile; this account groups the ones held with OpenRouter. */
export const openRouterAccount = 'openrouter';

/** Asks OpenRouter about one of the user's keys. The key goes only to OpenRouter: a redirect is an error. */
export async function askOpenRouter(path: 'key' | 'credits', key: string, signal?: AbortSignal): Promise<{ response: Response; body: unknown }> {
  let response: Response;
  try {
    response = await device.fetch(`${openRouterUrl}/${path}`, { headers: { Authorization: `Bearer ${key.trim()}` }, redirect: 'error', signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error('Não consegui falar com o OpenRouter. Verifique a internet e tente de novo.');
  }
  return { response, body: await response.json().catch(() => undefined) };
}
