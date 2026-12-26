import { DateTime, IANAZone } from 'luxon';
import { expect, it } from 'vitest';

const exact = IANAZone.prototype.offset;
const zones = ['America/Sao_Paulo', 'America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kolkata',
  'Pacific/Chatham', 'America/St_Johns', 'Asia/Kathmandu', 'Africa/Casablanca', 'Antarctica/Troll'];

it('mantém exatamente os deslocamentos do Luxon, inclusive nas transições', { timeout: 60_000 }, async () => {
  await import('../core/shared/zoneOffsets');
  expect(IANAZone.prototype.offset).not.toBe(exact);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const name of zones) {
    const zone = IANAZone.create(name);
    const samples: number[] = [];
    for (let i = 0; i < 1500; i++) samples.push(Date.UTC(1900, 0, 1) + random() * (Date.UTC(2100, 0, 1) - Date.UTC(1900, 0, 1)));
    // Every minute around each transition between 1970 and 2040: found by the day, then by the hour.
    const [hour, day] = [3_600_000, 24 * 3_600_000];
    let previous = exact.call(zone, Date.UTC(1970, 0, 1));
    for (let ts = Date.UTC(1970, 0, 1); ts < Date.UTC(2040, 0, 1); ts += day) {
      const next = exact.call(zone, ts + day);
      for (let at = ts; next !== previous && at < ts + day; at += hour) {
        if (exact.call(zone, at) !== exact.call(zone, at + hour)) for (let near = at - 2 * hour; near <= at + 2 * hour; near += 60_000) samples.push(near);
      }
      previous = next;
    }
    const right = samples.map(ts => exact.call(zone, ts));
    // The second pass reads the cached hours.
    for (const pass of [1, 2]) expect(samples.filter((ts, index) => zone.offset(ts) !== right[index]).map(ts => new Date(ts).toISOString()), `${name}, ${pass}`).toEqual([]);
  }
});

it('preserva datas locais na virada do horário de verão', async () => {
  await import('../core/shared/zoneOffsets');
  const gap = DateTime.fromISO('2027-03-14T02:30', { zone: 'America/New_York' });
  expect(gap.toISO()).toBe('2027-03-14T03:30:00.000-04:00');
  const fold = DateTime.fromISO('2027-11-07T01:30', { zone: 'America/New_York' });
  expect(fold.toISO()).toBe('2027-11-07T01:30:00.000-05:00');
  expect(fold.plus({ hours: 1 }).toISO()).toBe('2027-11-07T02:30:00.000-05:00');
  expect(DateTime.fromMillis(Date.UTC(2027, 10, 7, 5, 30), { zone: 'America/New_York' }).toISO()).toBe('2027-11-07T01:30:00.000-04:00');
});
