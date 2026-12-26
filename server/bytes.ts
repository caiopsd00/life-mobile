import type { IncomingMessage } from 'node:http';
import { CopyError } from './copies.ts';

/** What came with a request, up to a limit. */
export async function readBytes(request: IncomingMessage, limit: number) {
  const pieces: Buffer[] = [];
  let size = 0;
  for await (const piece of request as AsyncIterable<Buffer>) {
    size += piece.length;
    if (size <= limit) pieces.push(piece);
  }
  // Only once all of it was sent: who is still sending would not hear the answer.
  if (size > limit) throw new CopyError('O pedido é grande demais.');
  return Buffer.concat(pieces);
}
