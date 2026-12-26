import ICAL from 'ical.js';
import { DateTime } from 'luxon';
import type { GoogleCalendar, GoogleDate, GoogleEvent } from '../../core/googleCalendar/types';

type Sent = { method: string; path: string; query: Record<string, string>; body?: Record<string, unknown>; account?: string;
  /** Who asked, when more than one does. */
  by?: string };
/** What happens to a request instead of the usual: no network, the answer lost on the way back, or Google's refusal. */
type Outcome = 'offline' | 'lost' | { status: number; reason: string } | ((request: Sent) => unknown);
type Stored = { info: GoogleCalendar & { accounts?: string[] }; events: Map<string, { event: GoogleEvent; seq: number; gone?: boolean }> };

export const zone = 'America/Sao_Paulo';
export const at = (day: string, time: string, timeZone = zone): GoogleDate =>
  ({ dateTime: DateTime.fromISO(`${day}T${time}`, { zone: timeZone }).toISO({ suppressMilliseconds: true })!, timeZone });
const instant = (when: GoogleDate) => when.dateTime ? DateTime.fromISO(when.dateTime) : DateTime.fromISO(when.date!, { zone });
const stamp = (when: DateTime, allDay: boolean) => allDay ? when.toFormat('yyyyMMdd') : when.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
const like = ({ date, timeZone }: GoogleDate, when: DateTime): GoogleDate => date ? { date: when.toISODate()! } : { dateTime: when.toISO({ suppressMilliseconds: true })!, timeZone };
/** A day of a series as Google gives it while it is like the others. */
function dayOf(series: GoogleEvent, { start, end }: { start: DateTime; end: DateTime }): GoogleEvent {
  const { recurrence: _recurrence, ...inherited } = series;
  const from = like(series.start!, start);
  return { ...inherited, id: `${series.id}_${stamp(start, !!from.date)}`, recurringEventId: series.id, originalStartTime: from, start: from, end: like(series.start!, end) };
}
function caller(init: RequestInit) {
  const [, account, by] = (init.headers as Record<string, string> | undefined)?.Authorization?.split(':') ?? [];
  return { account, by };
}
const refusal = (status: number, reason: string) => Response.json({ error: { errors: [{ reason }] } }, { status });

/**
 * A Google Calendar in memory with what its API documents and the Life relies on: sync cursors, partial PATCH, the caller's
 * own ids (409), an occurrence addressed by its series and original start, move, and which writes e-mail the guests.
 */
export class FakeGoogle {
  private seq = 1;
  private oldest = 0;
  private readonly calendars: Map<string, Stored>;
  /**
   * What a new time of a series does to its days changed, or deleted, on their own. Google starts them over: whoever reads only what
   * changed gets the former ones as cancelled, and a whole reading no longer has them. The other two are for caution: they go along,
   * with the name of their new time, or stay as they were.
   */
  movedDays: 'startOver' | 'goAlong' | 'stay' = 'startOver';
  readonly requests: Sent[] = [];
  readonly emails: string[] = [];
  private readonly rules: { match: (request: Sent) => boolean; outcome: Outcome; times: number }[] = [];
  constructor(...calendars: Stored['info'][]) {
    this.calendars = new Map(calendars.map(info => [info.id, { info: { timeZone: zone, accessRole: 'owner', defaultReminders: [], ...info }, events: new Map() }]));
  }
  put(calendarId: string, event: GoogleEvent) {
    const saved: GoogleEvent = { status: 'confirmed', iCalUID: `${event.id}@google.com`, organizer: { email: calendarId, self: true } as GoogleEvent['organizer'],
      reminders: { useDefault: true }, ...event, etag: `"${++this.seq}"` };
    this.calendars.get(calendarId)!.events.set(event.id, { event: saved, seq: this.seq });
    return saved;
  }
  /** The next `times` requests that match go wrong; what is returned undoes it. */
  fail(outcome: Outcome, match: (request: Sent) => boolean = () => true, times = Infinity) {
    const rule = { match, outcome, times };
    this.rules.push(rule);
    return () => { rule.times = 0; };
  }
  expireCursors() { this.oldest = ++this.seq; }
  writes() { return this.requests.filter(item => item.method !== 'GET'); }
  calendar(id: string) { return this.calendars.get(id)!.info; }
  event(calendarId: string, id: string) { return this.kept(calendarId, id); }
  private kept(calendarId: string, id: string) {
    const item = this.calendars.get(calendarId)!.events.get(id);
    return item?.gone ? undefined : item?.event;
  }

  private occurrences(series: GoogleEvent, from: DateTime, to: DateTime) {
    const start = instant(series.start!).setZone(series.start!.timeZone ?? zone);
    const length = +instant(series.end!) - +instant(series.start!);
    const rule = series.recurrence?.find(line => line.startsWith('RRULE:'));
    const [, day, time] = /;UNTIL=(\d{8})(T\d{6}Z)?/.exec(rule ?? '') ?? [];
    const last = !day ? Infinity : time ? +DateTime.fromFormat(day + time, "yyyyMMdd'T'HHmmss'Z'", { zone: 'utc' })
      : +DateTime.fromFormat(day, 'yyyyMMdd', { zone: start.zone }).endOf('day');
    const excluded = new Set((series.recurrence ?? []).filter(line => line.startsWith('EXDATE')).flatMap(line => line.split(':')[1].split(',')));
    // As Google: the series' own start always shows, even outside its rule.
    const starts = new Map([[+start, start]]);
    if (rule) {
      const iterator = ICAL.Recur.fromString(rule.slice(6).replace(/;UNTIL=[^;]*/, '')).iterator(ICAL.Time.fromDateTimeString(start.toFormat("yyyy-MM-dd'T'HH:mm:ss")));
      for (let next = iterator.next(), steps = 0; next && steps < 500; next = iterator.next(), steps++) {
        const value = DateTime.fromISO(next.toString(), { zone: start.zone });
        if (+value > last || +value >= +to) break;
        starts.set(+value, value);
      }
    }
    return [...starts.values()].filter(value => +value <= last && +value < +to && +value + length > +from
      && ![value.toFormat("yyyyMMdd'T'HHmmss"), stamp(value, false), ...(series.start!.date ? [stamp(value, true)] : [])].some(name => excluded.has(name))).map(value => ({ start: value, end: value.plus(length) }));
  }
  /** Each event Google Agenda draws between two moments, the days of a series one by one. */
  private drawn(calendarId: string, begin: DateTime, end: DateTime) {
    const events = [...this.calendars.get(calendarId)!.events.values()].filter(item => !item.gone).map(item => item.event);
    return events.filter(event => event.status !== 'cancelled').flatMap(event => {
      if (event.recurringEventId) return [event];
      const apart = new Set(events.filter(item => item.recurringEventId === event.id).map(item => +instant(item.originalStartTime!)));
      return this.occurrences(event, begin, end).filter(item => !apart.has(+item.start)).map(item => event.recurrence ? dayOf(event, item) : event);
    }).filter(event => +instant(event.end!) > +begin && +instant(event.start!) < +end).sort((a, b) => +instant(a.start!) - +instant(b.start!));
  }
  /** What Google Agenda draws between two days: "day time title". */
  shows(calendarId: string, from: string, to: string) {
    const [begin, end] = [from, to].map(day => DateTime.fromISO(day, { zone }));
    return this.drawn(calendarId, begin, end).filter(event => +instant(event.start!) >= +begin).map(event => `${instant(event.start!).setZone(zone).toFormat('yyyy-MM-dd HH:mm')} ${event.summary}`);
  }
  private occurrence(calendarId: string, id: string): GoogleEvent | undefined {
    const [, seriesId, day] = /^(.+)_(\d{8})(?:T\d{6}Z)?$/.exec(id) ?? [];
    const series = seriesId && this.calendars.get(calendarId)!.events.get(seriesId)?.event;
    if (!series || series.status === 'cancelled') return undefined;
    const allDay = !!series.start!.date;
    const around = DateTime.fromFormat(day, 'yyyyMMdd', { zone: 'utc' });
    const found = this.occurrences(series, around.minus({ days: 1 }), around.plus({ days: 2 })).find(item => `${seriesId}_${stamp(item.start, allDay)}` === id);
    return found && dayOf(series, found);
  }
  private email(calendarId: string, event: GoogleEvent, what: string) {
    for (const guest of event.attendees ?? []) if (guest.email !== calendarId && !guest.self) this.emails.push(`${what} ${guest.email}: ${event.summary}`);
  }

  fetch = async (input: unknown, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const request: Sent = { method: init.method ?? 'GET', path: decodeURIComponent(url.pathname.replace('/calendar/v3', '')), query: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(String(init.body)) : undefined, ...caller(init) };
    this.requests.push(request);
    const rule = this.rules.find(item => item.times > 0 && item.match(request));
    if (rule) rule.times--;
    if (rule?.outcome === 'offline') throw new TypeError('Network request failed');
    if (typeof rule?.outcome === 'function') await rule.outcome(request);
    else if (typeof rule?.outcome === 'object') return refusal(rule.outcome.status, rule.outcome.reason);
    const response = this.answer(request);
    if (rule?.outcome === 'lost') throw new TypeError('Network request failed');
    return response;
  };
  private answer({ method, path, query, body, account }: Sent): Response {
    if (path === '/users/me/calendarList') {
      return Response.json({ items: [...this.calendars.values()].filter(({ info }) => !info.accounts || info.accounts.includes(account ?? '')).map(({ info }) => ({ ...info, primary: info.id === account || undefined })) });
    }
    if (path === '/colors') return Response.json({ event: {} });
    if (path === '/calendars') {
      const info = { timeZone: zone, accessRole: 'owner', defaultReminders: [], conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] },
        ...body, id: `${++this.seq}@group.calendar.google.com` } as Stored['info'];
      this.calendars.set(info.id, { info, events: new Map() });
      return Response.json(info);
    }
    // Whoever only reaches the agendas they made is refused here even for one of them, though Google documents otherwise.
    if (path.startsWith('/users/me/calendarList/')) return refusal(401, 'authError');
    const [, whole] = /^\/calendars\/([^/]+)$/.exec(path) ?? [];
    if (whole) {
      const { info } = this.calendars.get(whole) ?? {};
      if (method === 'DELETE' && this.calendars.delete(whole)) return new Response(null, { status: 204 });
      if (!info) return refusal(404, 'notFound');
      // What the agenda is to each account, as its role, is only in the list.
      const { accessRole: _role, defaultReminders: _reminders, backgroundColor: _color, ...agenda } = info;
      return Response.json(agenda);
    }
    const [, calendarId, eventId, extra] = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?(?:\/(move|instances))?$/.exec(path) ?? [];
    const calendar = this.calendars.get(calendarId);
    if (!calendar) return refusal(404, 'notFound');
    if (method !== 'GET' && !['owner', 'writer'].includes(calendar.info.accessRole!)) return refusal(403, 'forbidden');
    if (!eventId && query.singleEvents === 'true') return Response.json({ items: this.drawn(calendarId, DateTime.fromISO(query.timeMin), DateTime.fromISO(query.timeMax)) });
    if (!eventId && method === 'GET') {
      const since = query.syncToken ? Number(query.syncToken) : 0;
      if (query.syncToken && since < this.oldest) return refusal(410, 'fullSyncRequired');
      const items = [...calendar.events.values()].filter(item => item.seq > since
        && (query.syncToken || !item.gone && (item.event.status !== 'cancelled' || item.event.recurringEventId)));
      return Response.json({ items: items.map(item => item.event), nextSyncToken: String(this.seq) });
    }
    if (!eventId) {
      const created = { id: `google${++this.seq}`, ...body } as GoogleEvent;
      if (calendar.events.has(created.id)) return refusal(409, 'duplicate');
      // The call takes a moment to have its link, which comes as a change of the event.
      if (created.conferenceData?.createRequest) queueMicrotask(() => this.put(calendarId, { ...created, hangoutLink: `https://meet.google.com/${created.id}`, conferenceData: undefined }));
      const event = this.put(calendarId, created);
      if (query.sendUpdates === 'all') this.email(calendarId, event, 'convite');
      return Response.json(event);
    }
    const stored = this.kept(calendarId, eventId);
    if (extra === 'instances') return Response.json({ items: [] });
    if (extra === 'move') {
      if (!stored || stored.status === 'cancelled') return refusal(404, 'notFound');
      const target = this.calendars.get(query.destination)!;
      for (const [id, item] of [...calendar.events]) if (!item.gone && (id === eventId || item.event.recurringEventId === eventId)) {
        calendar.events.set(id, { event: { id, status: 'cancelled' }, seq: ++this.seq });
        target.events.set(id, { event: { ...item.event, organizer: { email: query.destination, self: true } as GoogleEvent['organizer'] }, seq: ++this.seq });
      }
      return Response.json(target.events.get(eventId)!.event);
    }
    const current = stored ?? this.occurrence(calendarId, eventId);
    if (!current) return refusal(404, 'notFound');
    if (method === 'GET') return Response.json(current);
    if (method === 'DELETE') {
      if (current.status === 'cancelled') return refusal(410, 'deleted');
      if (query.sendUpdates === 'all') this.email(calendarId, current, 'cancelamento');
      const { recurringEventId, originalStartTime } = current;
      calendar.events.set(eventId, { event: { id: eventId, status: 'cancelled', ...(recurringEventId ? { recurringEventId, originalStartTime } : {}) }, seq: ++this.seq });
      if (!recurringEventId) for (const [id, item] of [...calendar.events]) if (item.event.recurringEventId === eventId) calendar.events.delete(id);
      return new Response(null, { status: 204 });
    }
    if (current.status === 'cancelled') return refusal(404, 'notFound');
    const next: Record<string, unknown> = structuredClone(current);
    for (const [key, value] of Object.entries(body ?? {})) {
      if (key === 'attendeesOmitted') continue;
      if (value === null) delete next[key];
      else if (key === 'attendees' && body!.attendeesOmitted) {
        const [answer] = value as NonNullable<GoogleEvent['attendees']>;
        next.attendees = current.attendees?.map(guest => guest.email === answer.email ? { ...guest, ...answer } : guest);
      } else if (key === 'start' || key === 'end') {
        next[key] = Object.fromEntries(Object.entries({ ...next[key] as object, ...value as object }).filter(([, part]) => part !== null));
      } else next[key] = value;
    }
    const saved = this.put(calendarId, next as GoogleEvent);
    const allDay = !!saved.start!.date;
    const ahead = +instant(saved.start!) - +instant(current.start!);
    if (current.recurrence && this.movedDays !== 'stay' && (ahead || allDay !== !!current.start!.date)) {
      const apart = [...calendar.events.values()].filter(item => !item.gone && item.event.recurringEventId === eventId).map(item => item.event);
      for (const { id, recurringEventId, originalStartTime } of apart) {
        calendar.events.set(id, { event: { id, status: 'cancelled', recurringEventId, originalStartTime }, seq: ++this.seq, gone: true });
      }
      if (this.movedDays === 'goAlong' && allDay === !!current.start!.date) for (const event of apart) {
        const original = instant(event.originalStartTime!).plus(ahead);
        this.put(calendarId, { ...event, id: `${eventId}_${stamp(original, allDay)}`, originalStartTime: allDay ? { date: original.toISODate()! }
          : { ...event.originalStartTime, dateTime: original.toISO({ suppressMilliseconds: true })! } });
      }
    }
    if (query.sendUpdates === 'all') this.email(calendarId, saved, 'alteração');
    return Response.json(saved);
  }
}
