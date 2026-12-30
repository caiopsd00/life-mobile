import type { AskedOrder } from '../protocol/alarmOrders';
import type { Dismissal } from './dismissals';
import type { Snooze } from './alarmList';
import type { PanelAlarm, PanelKind } from './panelAlarms';
import type { QuickAlarmRequest } from './quickAlarm';

export type AlarmStatus = { exact: boolean; notifications: boolean; fullScreen: boolean; overlay: boolean; alarmChannel: boolean; alarmHeadsUp: boolean; reminderChannel: boolean; backgroundAllowed: boolean; bootReceiver?: boolean };
export type AlarmDiagnostics = {
  armedFor?: number; lastArmedFor?: number; receivedAt?: number; serviceAt?: number;
  activityCreatedAt?: number; screenRequestAt?: number; automaticScreenAt?: number; directRequestAt?: number; directScreenAt?: number; screenConditions?: string;
  ringingAt?: number; audioAt?: number; vibrationAt?: number; screenAt?: number; failureAt?: number; failure?: string;
};
export type AlarmTone = { title: string; uri: string };
/** A ring of an alarm, by the time it rings at. */
export type AlarmSpot = { source: string; at: number };
/**
 * What "Não perturbe" keeps from ringing: the standalone alarms, the ones of the agendas and the ones of the panel, by kind.
 * `except`: the agendas (or `noAgenda`) that still ring, so a new one starts in silence. `until`: 0 until it is turned off.
 */
export type Quiet = { standalone: boolean; agendas: boolean; except: string[]; domo: PanelKind[]; until: number };
/** A ring it keeps to go out when it ends, by the time it was due. */
export type KeptRing = AlarmSpot & { title: string };
/** What `takeOpenedAlarm` gives when the user taps its notification. */
export const quietSource = 'nao-perturbe';
/** The part of Android that rings, built into the same APK (`modules/life-alarms`). */
export type PhoneAlarms = {
  status: () => AlarmStatus;
  diagnostics: () => AlarmDiagnostics;
  replacePlan: (jobs: string, signatures: string, pauses: string, generatedAt: number, replenishAt: number, held: string) => Promise<AlarmStatus>;
  completeRenewal: (request: string, success: boolean) => void;
  /** Only where the alarms are of another device: that one makes its own plan, when this gets there. */
  askForPlan?: () => Promise<unknown>;
  /** Only there too: what `job` does to the alarms does not go yet. It comes out, to go along with a change of the agenda, both or neither. */
  gather?: (job: () => Promise<unknown>) => Promise<AskedOrder[]>;
  /** Asks the Air Domo panel every 5 minutes for the guest messages that need the host; an empty address stops it. */
  watchAirDomo: (address: string) => Promise<void>;
  /** Asks it right now: a case just solved or archived there ends its alarm, which nothing on the phone turns off. */
  checkAirDomo: () => void;
  /** The alarms of that panel still to ring. Absent where the alarms are of another device. */
  panelAlarms?: () => PanelAlarm[];
  /** Asks the Life's server, along with the panel, if it has more for the alarms than `line` and `cursor`, and then for a renewal; an empty address stops it. `held`: the `heldMark` the server knows. */
  followServer: (address: string, line: string, cursor: number, held: string) => Promise<void>;
  /** "Não perturbe" while it is on, with what it keeps, by their times. Absent where the alarms are of another device and it did not tell. */
  quiet?: () => (Quiet & { kept: KeptRing[] }) | null;
  /** Turns it on, or changes it while on (`Quiet`): what is marked stops ringing, and what no longer is rings now. False when nothing is marked or `until` passed. */
  setQuiet?: (quiet: string) => Promise<boolean>;
  /** Turns it off: what it kept rings now. */
  endQuiet?: () => Promise<void>;
  /** Changes with what `heldRings`, `dispensed`, `dismissals`, `reactivated` and `quiet` tell, and not with time alone. */
  heldMark: () => string;
  listAlarmSounds: () => Promise<AlarmTone[]>;
  /** Plays a sound once, for the user to choose; null plays the system's alarm sound. It replaces the one that plays. */
  playAlarmSound: (uri: string | null) => Promise<void>;
  stopAlarmSound: () => Promise<void>;
  requestExact: () => Promise<boolean | void>;
  requestNotifications: () => Promise<void>;
  requestFullScreen: () => Promise<boolean | void>;
  requestOverlay: () => Promise<boolean | void>;
  openChannelSettings: (mode: 'alarm' | 'notification') => Promise<void>;
  /** Snoozes waiting to ring again, by alarm source. */
  snoozes: () => Snooze[];
  /** Every ring that no longer depends on the plan: the snoozes, and also the ones in the queue, ringing or late. */
  heldRings: () => Snooze[];
  /** Moves only the ring at this time to `to`, earlier or later. False when it no longer waits, or `to` passed or falls in a pause. */
  moveAlarm: (source: string, at: number, to: number) => Promise<boolean>;
  /** Rings once more, at this time, an alarm (`AlertJob`) whose own time passed. False while it rings or waits, or in a pause. */
  ringAgain: (job: string, at: number) => Promise<boolean>;
  /** The sources of the alarms `ringAgain` still keeps, waiting, ringing or snoozed. */
  reactivated: () => string[];
  /** Turns off the ring at this time, upcoming, postponed, in snooze or in the queue, and records it among the dismissed ones; not the one that rings now. */
  dismissAlarm: (source: string, at: number) => Promise<boolean>;
  /** Brings back a ring `dismissAlarm` turned off, as it was; false when it can no longer ring. */
  undoDismissal: (source: string, at: number) => Promise<boolean>;
  cancelSnooze: (source: string) => Promise<boolean>;
  dispensed: () => AlarmSpot[];
  /** Recently dismissed alarms; each new one clears those dismissed more than 12 hours earlier. */
  dismissals: () => Dismissal[];
  restoreDispensed: (source: string) => Promise<void>;
  /** Dismisses this ring once more, after `restoreDispensed` brought it back. */
  dispenseAgain: (source: string, at: number) => Promise<boolean>;
  /** Alarms created with the buttons of event notifications, not yet saved in the agenda. */
  quickAlarms: () => QuickAlarmRequest[];
  acknowledgeQuickAlarms: (keys: string[]) => Promise<void>;
  /** The event notifications on screen: the event of each one and when its occurrence starts. */
  eventNotices: () => Promise<{ tag: string; source: string; start: number }[]>;
  /** Brings back, in silence, the notifications of events already notified and still ahead. */
  restoreEventNotices: () => Promise<void>;
  /** The same, only the first time after each installation of the APK. */
  restoreEventNoticesOnce: () => Promise<void>;
  removeEventNotices: (tags: string[]) => Promise<void>;
  /** The events (`EventNotice[]`) of the notifications on screen as they are now: what changed in them shows in silence. */
  updateEventNotices: (events: string) => Promise<void>;
  /** The source of the alarm whose notification the user tapped, once for each tap. */
  takeOpenedAlarm: () => string | null;
};
