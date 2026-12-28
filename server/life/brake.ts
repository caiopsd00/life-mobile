import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { NotSent } from '../../core/googleCalendar/http.ts';
import { replaceFile } from '../files.ts';

/** More than this in a few minutes is not someone using the Life, who can delete a whole range of days at once. */
const window = 10 * 60_000;
export const most = { removals: 150, changes: 400 };

/**
 * What goes from the server to Google: each request that changes something is noted, without what is in it, and too many of them
 * at once stop everything that would change Google until the user says to go on. Reading goes on.
 */
export function brakedNetwork(folder: string, fetcher: typeof fetch, now: () => number = Date.now) {
  const stopped = join(folder, 'parado.json');
  let recent: { at: number; removes: boolean }[] = [];
  const braked = () => existsSync(stopped);
  return {
    braked,
    release() { recent = []; rmSync(stopped, { force: true }); },
    async fetch(input: Parameters<typeof fetch>[0], init?: RequestInit) {
      const url = new URL(input instanceof Request ? input.url : input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (method === 'GET' || url.origin !== 'https://www.googleapis.com') return fetcher(input, init);
      if (!braked()) {
        recent = [...recent.filter(({ at }) => at > now() - window), { at: now(), removes: method === 'DELETE' }];
        const removals = recent.filter(({ removes }) => removes).length;
        if (recent.length > most.changes || removals > most.removals) replaceFile(stopped, JSON.stringify({ at: now(), changes: recent.length, removals }));
      }
      if (braked()) throw new NotSent('O servidor parou de mandar mudanças ao Google, porque eram muitas de uma vez. Confira a sua agenda.');
      const note = (end: string) => appendFileSync(join(folder, `google-${new Date(now()).toISOString().slice(0, 7)}.log`), `${new Date(now()).toISOString()} ${method} ${url.pathname} ${end}\n`, { mode: 0o600 });
      try {
        const response = await fetcher(input, init);
        note(String(response.status));
        return response;
      } catch (error) { note('sem resposta'); throw error; }
    },
  };
}
