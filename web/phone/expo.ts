import { alarms } from './alarms';

export const requireOptionalNativeModule = (name: string) => name === 'LifeAlarms' ? alarms : null;
