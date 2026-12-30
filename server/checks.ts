import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import { settle } from './files.ts';

type Check = { at: number; rows: number; different: number };

/**
 * One line for each comparison with the phone, the same or not, and nothing of what was compared: a day without a line was not
 * compared. `last`: the one kept from before, which opens the file.
 */
export function checksLog(folder: string, last: () => Check | undefined) {
  const path = join(folder, 'conferencias.log');
  /** `why`: what makes the differences no fault to look into. Without a line, the comparison is as good. */
  function note({ at, rows, different }: Check, why?: string) {
    try {
      const kept = existsSync(path) ? readFileSync(path, 'utf8') : '';
      // A line a power cut left halfway stays apart from this one.
      const apart = kept && !kept.endsWith('\n') ? '\n' : '';
      appendFileSync(path, `${apart}${DateTime.fromMillis(at, { zone: 'America/Sao_Paulo' }).toFormat('yyyy-MM-dd HH:mm')} registros=${rows} diferenças=${different}${different && why ? ` (${why})` : ''}\n`, { mode: 0o600 });
      settle(path);
    } catch (error) { console.error(error); }
  }
  try {
    const before = existsSync(path) ? undefined : last();
    if (before) note(before);
  } catch (error) { console.error(error); }
  return note;
}
