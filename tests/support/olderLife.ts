import { sharedTables } from '../../core/protocol/mirrorFormat';

/** Takes out of a database what the Life notes of each change since version 25, for a test to leave it as an older one had it. */
export const beforeSides = sharedTables.flatMap(table => ['insert', 'update', 'delete'].map(kind => `DROP TRIGGER touched_${table}_${kind};`)).join(' ');
