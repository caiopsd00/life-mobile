export const openRouterUrl = 'https://openrouter.ai/api/v1';

/** How the page on the computer talks to OpenRouter: by the server, which has the keys. */
export type KeyKind = 'chat' | 'management';
/** What the page has in the place of each key: that there is one. */
export const keyMarks: Record<KeyKind, string> = { chat: 'servidor:chat', management: 'servidor:gerenciamento' };
/** In an answer that came from OpenRouter, and not from the server itself. */
export const passedOn = 'x-openrouter';
