import { DateTime } from 'luxon';
import { planEntryAlerts, type Calendar, type Entry } from '../../core/model';

/** The alerts of several records together, in order, as the app plans them one by one. */
export function planAlerts(entries: Entry[], calendars: Calendar[], now: DateTime = DateTime.local()) {
  const plans = entries.map(entry => planEntryAlerts(entry, calendars.find(calendar => calendar.id === entry.calendarId), now));
  const renewals = plans.flatMap(plan => plan.replenishAt ?? []);
  return { jobs: plans.flatMap(plan => plan.jobs).sort((a, b) => a.at - b.at), replenishAt: renewals.length ? Math.min(...renewals) : undefined };
}

export const alertJobs = (...input: Parameters<typeof planAlerts>) => planAlerts(...input).jobs;
