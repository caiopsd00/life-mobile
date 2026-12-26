import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, vi } from 'vitest';
import { sharedTables } from '../../core/protocol/mirrorFormat';

/** The Life on the phone and on the server, each with its own code and database, and what they tell each other. */

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** One of the two, opened on a folder: again on the same one, it is the Life closed and opened. */
export async function openSide(folder?: string) {
  vi.resetModules();
  if (!folder) folders.push(folder = mkdtempSync(join(tmpdir(), 'life-lado-')));
  (await import('../../server/device')).runHere(folder);
  const parts = {
    storage: await import('../../core/storage'), phone: await import('../../core/storage/exchangePhone'), server: await import('../../core/storage/exchangeServer'),
    model: await import('../../core/model'), recurring: await import('../../core/model/recurringEvents'), taken: await import('../../core/shared/takenOver'),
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
/** The phone and the server, talking through a connection that can fail. */
export async function twoSides() {
  const server = await openSide();
  await server.storage.prepareDatabase();
  await server.server.beServer();
  const sides = {
    phone: await openSide(), server, cursor: -1, held: false,
    /** Talks until neither has anything to tell; a message lost ends it there. */
    async talk(lose: () => Lost = () => undefined, limit = 60) {
      for (let turn = 0; turn < 80; turn++) {
        const request = copy(await sides.phone.phone.readExchange(sides.cursor, limit, sides.held));
        const lost = lose();
        if (lost === 'request') return;
        const answer = copy(await sides.server.server.answerExchange(request));
        if (lost === 'answer') return;
        sides.cursor = answer.cursor;
        const { left } = await sides.phone.phone.takeAnswer(answer);
        if (answer.apart || sides.held && left) return answer;
        if (answer.cursor === request.to && request.last && !left && !answer.more) return answer;
      }
      throw new Error('A conversa não termina.');
    },
    async pass(parts: string[]) {
      await sides.talk();
      expect(await sides.phone.phone.passToServer(parts, sides.cursor)).toBe(true);
      await sides.talk();
    },
    async reopen(which: 'phone' | 'server') {
      sides[which] = await openSide(sides[which].folder);
      if (which === 'phone') sides.cursor = -1;
    },
    expectSame() {
      expect(sides.server.rows()).toEqual(sides.phone.rows());
      for (const side of [sides.phone, sides.server]) expect(side.ask('PRAGMA foreign_key_check')).toEqual([]);
    },
  };
  return sides;
}
