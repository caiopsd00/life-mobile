/** What the phone tells of its alarms besides the database, for the list to say. Until it tells, nothing is waiting or was turned off. */
const alarms = { snoozes: () => [], heldRings: () => [], dispensed: () => [], dismissals: () => [] };
export const requireOptionalNativeModule = (name: string) => name === 'LifeAlarms' ? alarms : null;
