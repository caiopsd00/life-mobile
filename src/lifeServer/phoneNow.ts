import { DateTime } from 'luxon';
import { readAccount } from '../account/auth';
import { device } from '../../core/device';
import type { MirrorPhone } from '../../core/protocol/mirrorFormat';
import { listGoogleAccounts } from '../../core/storage';
import { alarms } from '../phone/alarms';
import { readChoices, restorableChoices } from './backup';

/** An Android that does not answer keeps nothing else from going. */
function held<Name extends Exclude<keyof MirrorPhone['alarms'], 'quiet'>>(name: Name): MirrorPhone['alarms'][Name] {
  try { return (alarms?.[name]() ?? []) as MirrorPhone['alarms'][Name]; } catch { return [] as MirrorPhone['alarms'][Name]; }
}
function quiet() { try { return alarms?.quiet?.() ?? undefined; } catch { return undefined; } }
/** What the server shows of this phone besides its database. */
export async function phoneNow(): Promise<MirrorPhone> {
  const [account, accounts] = [await readAccount(), await listGoogleAccounts()];
  return {
    zone: DateTime.local().zoneName!, workspace: device.workspace, profile: account?.id, accounts: accounts.map(({ email }) => email).sort(), preferences: account ? await readChoices(account.id, restorableChoices(account.id)) : {},
    alarms: { snoozes: held('snoozes'), heldRings: held('heldRings'), dispensed: held('dispensed'), dismissals: held('dismissals'), reactivated: held('reactivated'), quiet: quiet() },
  };
}
