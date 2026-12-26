/** What a safety copy of the Life carries, agreed between the phone and the server. */
export type CopyFile = { name: string; bytes: number; sha256: string };
export type CopyManifest = {
  files: CopyFile[];
  /** How many rows each table had on the phone. */
  counts: Record<string, number>;
  /** The choices kept outside the database. Never a key, a password or an authorization. */
  preferences: Record<string, string>;
  /** Sent by the phone right before it goes back to an older copy: the way to come back from that. */
  beforeRestore?: boolean;
  /** Of the database the server itself keeps, for a phone that does not have it to begin from. */
  fromServer?: boolean;
};
/** A copy the server keeps, as the phone lists them. `version` is of its database. */
export type KeptCopy = { name: string; at: number; version: number; counts: Record<string, number>; beforeRestore?: boolean; fromServer?: boolean };

export const copyDatabase = 'life.db';
/** Whose Life it is, among the choices: the conversations and some of the choices are kept by it. */
export const copiedProfile = 'life.profile';
export const countedTables = [
  'calendars', 'entries', 'google_accounts', 'google_sources', 'google_events', 'google_creations', 'google_outbox',
  'display_settings', 'assistant_messages', 'assistant_memory', 'assistant_costs',
] as const;
/** The database, the assistant's attachments and the profile photo. */
export const validCopyFile = (name: unknown): name is string =>
  typeof name === 'string' && (name === copyDatabase || /^(anexos|foto)\/[A-Za-z0-9][A-Za-z0-9-]*\.[A-Za-z0-9]+$/.test(name));
