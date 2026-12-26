import { releasePath } from './config.ts';
import { releaseStore } from './phases.ts';

// node server/liberar.ts <fase>: only after the data of the step before was checked.
const releases = releaseStore(releasePath);
if (process.argv[2]) releases.save(Number(process.argv[2]));
console.log(`Fase liberada: ${releases.read()}`);
