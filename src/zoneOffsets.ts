import { IANAZone, SystemZone } from 'luxon';

// Luxon asks Intl for the UTC offset of every date in a named zone. On Android,
// Hermes answers through the platform ICU, which makes each date expensive.
// Offsets only change at transitions months apart, so one value is kept per
// hour once both ends of that hour agree. An hour containing a transition is
// never cached, which keeps every result identical to Luxon's.
const bucket = 3_600_000;
const maxBuckets = 20_000;
const cached = Symbol('cached zone offset');
type Patched = IANAZone['offset'] & { [cached]?: true };

export function installZoneOffsetCache() {
  const prototype = IANAZone.prototype as { offset: Patched };
  if (prototype.offset[cached]) return;
  const exact = prototype.offset;
  const zones = new Map<string, Map<number, number>>();
  const offset: Patched = function (this: IANAZone, ts: number) {
    if (!Number.isFinite(ts) || !this.isValid) return exact.call(this, ts);
    const start = Math.floor(ts / bucket) * bucket;
    let hours = zones.get(this.name);
    if (!hours) zones.set(this.name, hours = new Map());
    const known = hours.get(start);
    if (known !== undefined) return known;
    const first = exact.call(this, start);
    // Luxon resolves offsets to whole seconds; the last second of the hour closes it.
    if (first !== exact.call(this, start + bucket - 1000)) return exact.call(this, ts);
    if (hours.size >= maxBuckets) hours.clear();
    hours.set(start, first);
    return first;
  };
  offset[cached] = true;
  prototype.offset = offset;
}

// Luxon's system zone builds a new Intl formatter every time its name is read,
// and the name is part of many cache keys. Read it again at most once a second
// so a zone change while traveling still appears almost immediately.
export function installSystemZoneNameCache(ttl = 1000) {
  const prototype = SystemZone.prototype as { name: string };
  const descriptor = Object.getOwnPropertyDescriptor(SystemZone.prototype, 'name');
  if (!descriptor?.get || (descriptor.get as { [cached]?: true })[cached]) return;
  const read = descriptor.get;
  let name: string | undefined;
  let readAt = -Infinity;
  const get = function (this: typeof prototype) {
    const now = Date.now();
    if (name === undefined || now - readAt >= ttl || now < readAt) {
      name = read.call(this) as string;
      readAt = now;
    }
    return name;
  } as (() => string) & { [cached]?: true };
  get[cached] = true;
  Object.defineProperty(SystemZone.prototype, 'name', { ...descriptor, get });
}

installZoneOffsetCache();
installSystemZoneNameCache();
