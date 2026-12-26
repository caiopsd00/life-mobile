import { sharedTables } from '../../core/protocol/mirrorFormat';

/** Takes out of a database what the Life has since version 25, for a test to leave it as an older one had it. */
export const beforeSides = "UPDATE display_settings SET body = json_set(body, '$.defaults', json((SELECT body FROM life_settings))) WHERE EXISTS (SELECT 1 FROM life_settings); " + sharedTables.flatMap(table => ['insert', 'update', 'delete'].map(kind => `DROP TRIGGER touched_${table}_${kind};`)).join(' ') + ' DROP TABLE life_settings; DROP TABLE alarm_orders; ';
