import { device } from '../device';
import type { ServerAction } from '../protocol/serverActions';
import { recordKeptHere } from '../storage';

/** Does at once what a record needs where it is kept: here, or in the server. */
export async function onItsSide<T>(entryId: string, here: () => Promise<T>, action: ServerAction, ...args: unknown[]): Promise<T> {
  if (await recordKeptHere(entryId)) return here();
  if (!device.server) throw new Error('Isto ainda é cuidado pelo celular. Mude por lá, ou passe para o servidor.');
  return device.server.run<T>(action, ...args);
}
