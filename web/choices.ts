import type { DisplaySettings, FilteredScreen, ScreenFilter } from '../core/settings/displaySettings';

/** What was chosen on this computer. It stays in this browser; what was not chosen here follows the phone. */
export type Choices = Partial<Pick<DisplaySettings, 'agenda' | 'timeline'>> & { screens?: Partial<Record<FilteredScreen, ScreenFilter>> };
const key = 'life.telas.v1';

/** A window fits the whole week: until something else is chosen here, the computer opens on it. */
const week = { view: 'grid', days: 7, step: 60 } as const;

export function readChoices(): Choices {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') as Choices; } catch { return {}; }
}
export const saveChoices = (choices: Choices) => localStorage.setItem(key, JSON.stringify(choices));

export const withChoices = (phone: DisplaySettings, { agenda = week, timeline = phone.timeline, screens }: Choices): DisplaySettings =>
  ({ ...phone, agenda, timeline, screens: { ...phone.screens, ...screens } });

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Keeps from `next` only the parts that changed: the others go on following the phone. */
export function choose(choices: Choices, shown: DisplaySettings, next: DisplaySettings): Choices {
  const screens = { ...choices.screens };
  for (const screen of Object.keys(next.screens) as FilteredScreen[]) if (!same(shown.screens[screen], next.screens[screen])) screens[screen] = next.screens[screen];
  return { ...choices, screens, ...(same(shown.agenda, next.agenda) ? {} : { agenda: next.agenda }), ...(same(shown.timeline, next.timeline) ? {} : { timeline: next.timeline }) };
}
