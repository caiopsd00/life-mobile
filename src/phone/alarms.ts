import { requireOptionalNativeModule } from 'expo';
import type { PhoneAlarms } from '../../core/alarms/phoneAlarms';

/** The alarms module, built into the same APK; absent only outside Android, as in the tests. */
export const alarms = requireOptionalNativeModule<PhoneAlarms>('LifeAlarms');
