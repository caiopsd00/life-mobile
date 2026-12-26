import './loader.ts';
import { runHere } from './device.ts';
import { talkWith } from './worker.ts';

/**
 * Reads one database for the page on the computer. `viewing.ts` starts it as a process of its own for each database, as the Life
 * keeps one open per process. It has no way to change anything: only the reads of `reads.ts` run.
 */
runHere(process.argv[2]);
const { answerRead } = await import('./reads.ts');
talkWith(process, answerRead);
process.on('disconnect', () => process.exit());
