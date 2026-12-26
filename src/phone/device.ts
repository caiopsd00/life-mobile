import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import { fetch } from 'expo/fetch';
import * as SecureStore from 'expo-secure-store';
import { runOn } from '../../core/device';
import type { GoogleAccounts } from '../../core/googleCalendar/access';
import { encodeAttachment } from '../assistant/attachments';
import { alarms } from './alarms';
import { lifeServer } from '../lifeServer/exchange';
import { openDatabase } from './database';

/** What the phone gives the Life's rules. `index.ts` brings it first: Android also wakes the app with no screen, to renew the alarms. */
const kept = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
runOn({
  place: 'phone',
  newId: randomUUID,
  fetch,
  choices: {
    read: key => SecureStore.getItemAsync(key, kept),
    save: (key, value) => SecureStore.setItemAsync(key, value, kept),
    forget: key => SecureStore.deleteItemAsync(key, kept),
  },
  openDatabase,
  google: requireOptionalNativeModule<GoogleAccounts>('LifeGoogleCalendar'),
  alarms,
  server: lifeServer,
  readAttachment: encodeAttachment,
  workspace: { domain: process.env.EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN, label: process.env.EXPO_PUBLIC_LIFE_WORKSPACE_LABEL },
});
