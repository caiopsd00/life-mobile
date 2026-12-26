import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, vi } from 'vitest';
import type { GoogleAccounts } from '../../core/googleCalendar/access';
import { sharedTables } from '../../core/protocol/mirrorFormat';
import type { LifeServer, ServerAction } from '../../core/protocol/serverActions';
import { fromWire, toWire } from '../../core/protocol/wire';
import type { FakeGoogle } from './fakeGoogle';

/** The Life on the phone and on the server, each with its own code and database, and what they tell each other. */

const folders: string[] = [];
afterEach(() => { vi.unstubAllGlobals(); for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** One of the two, opened on a folder: again on the same one, it is the Life closed and opened. `name`: how it says who it is to Google. */
export async function openSide(folder?: string, name = '', server?: LifeServer) {
  vi.resetModules();
  if (!folder) folders.push(folder = mkdtempSync(join(tmpdir(), 'life-lado-')));
  (await import('../../server/device')).runHere(folder);
  const authorize = async (email: string) => ({ email, accessToken: `teste:${email}:${name}` });
  Object.assign((await import('../../core/device')).device, { place: server ? 'phone' : 'computer', server, google: name ? { authorize, authorizeCreate: authorize, forgetToken: async () => undefined } as Partial<GoogleAccounts> : null });
  const parts = {
    storage: await import('../../core/storage'), phone: await import('../../core/storage/exchangePhone'), server: await import('../../core/storage/exchangeServer'),
    model: await import('../../core/model'), recurring: await import('../../core/model/recurringEvents'), taken: await import('../../core/shared/takenOver'),
    device: (await import('../../core/device')).device, alarms: await import('../../core/alarms/alarms'), alarmList: await import('../../core/alarms/alarmList'),
    alarmPlan: await import('../../core/alarms/plan'), alarmActions: await import('../../core/alarms/alarmActions'), far: await import('../../core/alarms/farAlarms'),
    sync: await import('../../core/googleCalendar/sync'), events: await import('../../core/googleCalendar/eventActions'), first: await import('../../core/googleCalendar/seriesFirst'),
  };
  const path = join(folder, 'life.db');
  /** Reads the database by the side, without the Life. */
  const ask = <T>(sql: string, ...values: (string | number)[]) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare(sql).all(...values) as T[]; } finally { db.close(); }
  };
  return { ...parts, folder, ask, rows: () => Object.fromEntries(sharedTables.map(table => [table, ask<object>(`SELECT * FROM ${table}`).map(row => JSON.stringify(row, Object.keys(row).sort())).sort()])) };
}
export type Side = Awaited<ReturnType<typeof openSide>>;

export type Lost = 'request' | 'answer' | undefined;
/** The phone and the server, talking through a connection that can fail; with `google`, both connected to the account of `me`. */
export async function twoSides(google?: FakeGoogle, me = 'eu@exemplo.com') {
  if (google) vi.stubGlobal('fetch', google.fetch);
  const connect = async (side: Side) => { await side.storage.connectGoogleAccount(me); await side.storage.setGoogleWritePermission(me, true); };
  const openServer = async (folder?: string) => {
    const side = await openSide(folder, google && 'servidor');
    await side.storage.prepareDatabase();
    await side.server.beServer();
    return side;
  };
  const server = await openServer();
  if (google) await connect(server);
  /** What the phone asks the server to do at once: everything it has goes first, and what came of it is there at the end. */
  const live: LifeServer = { async run<T>(action: ServerAction, ...args: unknown[]) {
    if (sides.offline) throw new TypeError('Network request failed');
    if (action !== 'sendQueuedGoogleCreation') sides.phone.sync.releaseSending();
    await sides.talk();
    const { sync, events } = sides.server;
    const does = { ...events, sendQueuedGoogleCreation: sync.sendQueuedGoogleCreation, stopGoogleCreation: sync.stopGoogleCreation }[action] as (...given: unknown[]) => Promise<unknown>;
    try { return fromWire(copy(toWire(await does(...fromWire(copy(toWire(args))) as unknown[])))) as T; } finally { await sides.talk(); }
  }, catchUp: async () => false, planning: () => () => undefined };
  const openPhone = (folder?: string) => openSide(folder, google && 'celular', live);
  const sides = {
    phone: await openPhone(), server, cursor: -1, held: false, offline: false,
    /** Talks until neither has anything to tell; a message lost ends it there. */
    async talk(lose: () => Lost = () => undefined, limit = 60) {
      for (let turn = 0; turn < 80; turn++) {
        const request = copy(await sides.phone.phone.readExchange(sides.cursor, limit, sides.held));
        const lost = lose();
        if (lost === 'request') return;
        const answer = copy(await sides.server.server.answerExchange(request));
        if (lost === 'answer') return;
        if (answer.apart) return answer;
        sides.cursor = answer.cursor;
        const { left } = await sides.phone.phone.takeAnswer(answer);
        if (sides.held && left) return answer;
        if (answer.cursor === request.to && request.last && !left && !answer.more) return answer;
      }
      throw new Error('A conversa não termina.');
    },
    async pass(parts: string[]) {
      await sides.talk();
      if (parts.length) expect(await sides.phone.phone.passToServer(parts, sides.cursor)).toBe(true);
      await sides.talk();
    },
    async reopen(which: 'phone' | 'server') {
      const { folder } = sides[which];
      sides[which] = which === 'phone' ? await openPhone(folder) : await openServer(folder);
      if (which === 'phone') sides.cursor = -1;
    },
    expectSame() {
      expect(sides.server.rows()).toEqual(sides.phone.rows());
      for (const side of [sides.phone, sides.server]) expect(side.ask('PRAGMA foreign_key_check')).toEqual([]);
    },
  };
  if (google) { await connect(sides.phone); await sides.phone.sync.syncGoogleCalendars(); }
  return sides;
}
export type TwoSides = Awaited<ReturnType<typeof twoSides>>;
