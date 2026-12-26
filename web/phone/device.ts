import type { MirrorPhone } from '../../src/lifeServer/mirrorFormat';

/** What the phone last told besides its database: the choices it keeps apart and the alarms Android holds. Nothing until it tells. */
export const device: { now?: MirrorPhone } = {};
