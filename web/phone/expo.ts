import { device } from './device';

const told = () => device.now?.alarms;
/** The alarms as Android has them on the phone, for the list to say. Until the phone tells, nothing is waiting or was turned off. */
const alarms = {
  snoozes: () => told()?.snoozes ?? [], heldRings: () => told()?.heldRings ?? [], dispensed: () => told()?.dispensed ?? [], dismissals: () => told()?.dismissals ?? [], reactivated: () => told()?.reactivated ?? [],
};
export const requireOptionalNativeModule = (name: string) => name === 'LifeAlarms' ? alarms : null;
