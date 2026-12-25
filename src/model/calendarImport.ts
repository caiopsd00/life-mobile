import { bytesToHex } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { strFromU8, unzipSync } from 'fflate';
import ICAL from 'ical.js';
import { DateTime } from 'luxon';
import { ownMessage } from '../shared/text';
import { icalDate, isIcalZone, resolveTime, serializeSchedule } from './icalSchedule';
import { colors, dayKey, freshEntry, type Calendar, type Entry } from './index';

export const maxCalendarFileSize = 32 * 1024 * 1024;
const calendarFile = /\.ics$/i;
const zipFile = /\.zip$/i;
const basename = (name: string) => name.split(/[\\/]/).pop() || name;
export const supportedCalendarFile = (name: string) => calendarFile.test(name) || zipFile.test(name);

export type ImportedCalendar = { calendar: Calendar; groups: Entry[][]; ignored: number };
export type CalendarImportResult = { calendars: number; entries: number; duplicates: number };

function unpackCalendarFile(name: string, bytes: Uint8Array) {
  if (bytes.length > maxCalendarFileSize) throw new Error('Arquivo muito grande. Selecione agendas menores ou os arquivos .ics separadamente.');
  if (calendarFile.test(name)) return [[name, bytes] as const];
  if (!zipFile.test(name)) throw new Error('Selecione um arquivo .ics ou um ZIP de exportação do Google Agenda.');
  let size = 0;
  let count = 0;
  const unpack = () => unzipSync(bytes, { filter: file => {
    if (!calendarFile.test(file.name) || file.name.startsWith('__MACOSX/') || basename(file.name).startsWith('._')) return false;
    size += file.compression === 0 ? file.size : file.originalSize;
    count++;
    if (size > maxCalendarFileSize || count > 256) throw new Error('ZIP muito grande. Selecione os arquivos .ics separadamente.');
    return true;
  } });
  let archive: ReturnType<typeof unpack>;
  try { archive = unpack(); }
  catch (error) { throw ownMessage(error) ? error : new Error('Não consegui abrir este ZIP. Baixe-o de novo do Google Agenda e tente outra vez.'); }
  const files = Object.entries(archive);
  if (!files.length) throw new Error('O ZIP não contém arquivos .ics.');
  return files;
}

const stableId = (prefix: string, ...parts: string[]) => `${prefix}-${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts))))}`;
export const calendarEventId = (calendarId: string, uid: string) => stableId('event', calendarId, uid.trim());
/** The id an imported occurrence that replaces one of a series gets: the series' UID and the occurrence's original start. */
export const calendarOccurrenceId = (calendarId: string, uid: string, key: string) => stableId('event', calendarId, uid.trim(), key);
const read = (component: ICAL.Component | undefined, key: string) => component?.getFirstPropertyValue(key);
const text = (component: ICAL.Component | undefined, key: string) => String(read(component, key) ?? '');
const cancelled = (component: ICAL.Component) => text(component, 'status').toUpperCase() === 'CANCELLED';
const supportedFrequency = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

function pickRevision(current: ICAL.Component | undefined, next: ICAL.Component) {
  if (!current) return next;
  const difference = Number(read(next, 'sequence') || 0) - Number(read(current, 'sequence') || 0);
  return (difference ? difference > 0 : text(next, 'dtstamp') >= text(current, 'dtstamp')) ? next : current;
}

function makeEntry(component: ICAL.Component, parent: ICAL.Component, calendarId: string, id: string,
  defaultZone: string, replaced: ICAL.Property[], master?: ICAL.Component): Entry {
  const event = new ICAL.Event(component);
  if (!event.startDate) throw new Error('Compromisso sem início.');
  if (component.hasProperty('rrule')) {
    for (const property of component.getAllProperties('rrule')) {
      const rule = property.getFirstValue() as ICAL.Recur;
      if (!supportedFrequency.has(rule.freq) || ['BYHOUR', 'BYMINUTE', 'BYSECOND'].some(part => part in rule.parts)) {
        throw new Error('Frequência de repetição incompatível.');
      }
    }
  }
  const from = resolveTime(event.startDate, component, 'dtstart', defaultZone);
  const zone = from.isDate ? defaultZone : isIcalZone(from.zone.tzid) ? from.zone.tzid : 'UTC';
  const until = resolveTime(event.endDate, component, 'dtend', zone);
  const allDay = from.isDate;
  const start = icalDate(from, zone);
  const end = icalDate(until, zone).setZone(zone);
  if (!start.isValid || !end.isValid || +end < +start || allDay !== until.isDate) throw new Error('Datas inválidas.');
  const inclusiveEnd = allDay ? (+end > +start ? end.minus({ days: 1 }) : start) : end;
  const editEnd = !allDay && +end.startOf('minute') <= +start.startOf('minute') ? start.plus({ minutes: 1 }) : inclusiveEnd;
  const get = (key: string) => String(read(component, key) ?? read(master, key) ?? '');
  const attendees = component.getAllProperties('attendee');
  const guests = (attendees.length ? attendees : master?.getAllProperties('attendee') ?? [])
    .map(attendee => String(attendee.getFirstValue()).replace(/^mailto:/i, '')).join(', ');
  const classification = get('class').toLowerCase();
  const recurring = event.isRecurring() || component.hasProperty('exdate') || replaced.length > 0;
  const sourceKind = get('x-life-kind') || get('x-vida-kind');
  const exact = recurring || (!allDay && (start.second !== 0 || end.second !== 0 || !isIcalZone(from.zone.tzid)));
  return {
    ...freshEntry(id, calendarId, dayKey(start)),
    title: get('summary').trim() || 'Sem título', startDay: dayKey(start), endDay: dayKey(editEnd),
    kind: sourceKind === 'birthday' || sourceKind === 'away' ? sourceKind : 'event',
    startTime: start.toFormat('HH:mm'), endTime: editEnd.toFormat('HH:mm'), zone, allDay,
    location: get('location'), description: get('description'), guests,
    meeting: get('x-google-conference') || get('url'), attachment: get('attach'),
    visibility: classification === 'private' || classification === 'public' ? classification : 'default',
    busy: get('transp').toUpperCase() !== 'TRANSPARENT', mode: 'silent', offsets: [],
    ...(exact ? { icalSchedule: serializeSchedule(component, parent, replaced), icalSeries: recurring } : {}),
  };
}

function parseCalendar(filename: string, bytes: Uint8Array, color: string): ImportedCalendar {
  const source = strFromU8(bytes).replace(/^\uFEFF/, '').trim();
  if (!/^BEGIN:VCALENDAR\r?\n/i.test(source) || !/\r?\nEND:VCALENDAR$/i.test(source)) {
    throw new Error('O arquivo não é um calendário .ics válido.');
  }
  const parent = new ICAL.Component(ICAL.parse(source));
  if (parent.name !== 'vcalendar' || text(parent, 'version') !== '2.0') throw new Error('O arquivo não contém uma agenda iCalendar 2.0.');
  return readCalendarComponents(parent, basename(filename).replace(calendarFile, ''), color);
}

export function readCalendarComponents(parent: ICAL.Component, sourceId: string, color: string,
  decorate: (entry: Entry, component: ICAL.Component) => Entry = entry => entry): ImportedCalendar {
  const filenameKey = sourceId.normalize('NFC');
  const calendarId = stableId('ics', filenameKey);
  const calendar: Calendar = { id: calendarId, name: text(parent, 'x-wr-calname').trim() || filenameKey || 'Agenda importada', color, mode: 'silent', visible: true, imported: true };
  const calendarZone = text(parent, 'x-wr-timezone');
  const defaultZone = isIcalZone(calendarZone) ? calendarZone : DateTime.local().zoneName ?? 'UTC';
  const sources = new Map<string, { master?: ICAL.Component; overrides: Map<string, ICAL.Component> }>();
  let ignored = 0;
  for (const event of parent.getAllSubcomponents('vevent')) {
    const uid = text(event, 'uid').trim();
    if (!uid) { ignored++; continue; }
    const group = sources.get(uid) ?? { overrides: new Map<string, ICAL.Component>() };
    sources.set(uid, group);
    const recurrenceId = event.getFirstProperty('recurrence-id');
    if (recurrenceId) {
      try {
        const time = resolveTime(recurrenceId.getFirstValue() as ICAL.Time, event, 'recurrence-id', defaultZone);
        const key = time.isDate ? time.toString() : String(time.toUnixTime());
        const old = group.overrides.get(key);
        if (old) ignored++;
        group.overrides.set(key, pickRevision(old, event));
      } catch { ignored++; }
    } else {
      if (group.master) ignored++;
      group.master = pickRevision(group.master, event);
    }
  }
  const groups: Entry[][] = [];
  for (const [uid, { master, overrides }] of sources) {
    const replaced = [...overrides.values()].flatMap(event => event.getAllProperties('recurrence-id'));
    // Google exports individual exceptions. RANGE changes all subsequent instances,
    // so treating it as one replacement would produce a materially different series.
    if (master && (cancelled(master) || replaced.some(property => property.getParameter('range')))) {
      ignored += 1 + overrides.size;
      continue;
    }
    const id = calendarEventId(calendarId, uid);
    const group: Entry[] = [];
    if (master) {
      try { group.push(decorate(makeEntry(master, parent, calendarId, id, defaultZone, replaced), master)); }
      catch { ignored += 1 + overrides.size; continue; }
    }
    for (const [key, event] of overrides) {
      if (cancelled(event)) { ignored++; continue; }
      try {
        const override = decorate(makeEntry(event, parent, calendarId, calendarOccurrenceId(calendarId, uid, key), defaultZone, [], master), event);
        if (master) {
          override.icalParentId = id;
          override.recurrenceId = /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : Number(key) * 1000;
          group.push(override);
        } else {
          groups.push([override]);
        }
      } catch { ignored++; }
    }
    if (group.length) groups.push(group);
  }
  return { calendar, groups, ignored };
}

export function parseCalendarFile(name: string, bytes: Uint8Array, colorIndex = 0): ImportedCalendar[] {
  return unpackCalendarFile(name, bytes).map(([filename, data], index) => {
    try {
      return parseCalendar(filename, data, colors[(colorIndex + index) % colors.length]);
    } catch {
      throw new Error(`Não foi possível ler ${basename(filename)}. Confira se ele é um arquivo .ics exportado pelo Google Agenda.`);
    }
  });
}
