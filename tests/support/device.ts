import { type Device, runOn } from '../../core/device';

/** Gives the Life's rules only what a test speaks of: a rule that asks for anything else fails. */
export const runWith = (given: Partial<Record<keyof Device, unknown>>) => runOn(given as Device);
