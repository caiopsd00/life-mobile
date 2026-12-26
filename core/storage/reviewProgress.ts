import type { ReviewProgress } from '../../src/review/review';
import type { FilteredScreen } from '../settings/displaySettings';
import { database, runWrite } from './connection';

/** The review of a screen that was left halfway. */
export async function loadReviewProgress(screen: FilteredScreen): Promise<ReviewProgress | undefined> {
  const row = await (await database()).getFirstAsync<{ body: string }>('SELECT body FROM review_progress WHERE screen = ?', screen);
  return row ? JSON.parse(row.body) as ReviewProgress : undefined;
}

/** Without a `progress`, the review reached its end. */
export async function saveReviewProgress(screen: FilteredScreen, progress?: ReviewProgress) {
  if (progress) await runWrite('INSERT INTO review_progress VALUES (?, ?) ON CONFLICT(screen) DO UPDATE SET body = excluded.body', screen, JSON.stringify(progress));
  else await runWrite('DELETE FROM review_progress WHERE screen = ?', screen);
}
