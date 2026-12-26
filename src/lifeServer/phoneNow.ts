import { DateTime } from 'luxon';
import { readAccount } from '../account/auth';
import { device } from '../../core/device';
import type { MirrorPhone } from '../../core/protocol/mirrorFormat';
import { alarms } from '../phone/alarms';
import { readChoices, restorableChoices } from './backup';

/** An Android that does not answer keeps nothing else from going. */
function held<Name extends keyof MirrorPhone['alarms']>(name: Name): MirrorPhone['alarms'][Name] {
  try { return (alarms?.[name]() ?? []) as MirrorPhone['alarms'][Name]; } catch { return [] as MirrorPhone['alarms'][Name]; }
}
/** What the server shows of this phone besides its database. */
export async function phoneNow(): Promise<MirrorPhone> {
  const account = await readAccount();
  return {
    zone: DateTime.local().zoneName!, workspace: device.workspace, profile: account?.id, preferences: account ? await readChoices(account.id, restorableChoices(account.id)) : {},
    alarms: { snoozes: held('snoozes'), heldRings: held('heldRings'), dispensed: held('dispensed'), dismissals: held('dismissals'), reactivated: held('reactivated') },
  };
}
