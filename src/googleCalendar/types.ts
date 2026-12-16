/** Google Calendar's records, with the fields the Life asks for. */

export type GoogleDate = { date?: string; dateTime?: string; timeZone?: string };
export type GoogleReminder = { method?: string; minutes?: number };
export type GoogleAttendee = {
  email?: string; displayName?: string; organizer?: boolean; self?: boolean; optional?: boolean; resource?: boolean; responseStatus?: string; comment?: string;
};
export type GoogleAttachment = { fileUrl?: string; title?: string; mimeType?: string };
export type GooglePerson = { email?: string; displayName?: string; self?: boolean };
export type ConferenceData = {
  createRequest?: { requestId?: string; conferenceSolutionKey?: { type: string }; status?: { statusCode?: string } };
  conferenceSolution?: { key?: { type?: string } };
  entryPoints?: { entryPointType?: string; uri?: string; label?: string }[];
};
export type GoogleEvent = {
  id: string; etag?: string; iCalUID?: string; status?: string; recurringEventId?: string; originalStartTime?: GoogleDate;
  summary?: string; description?: string; location?: string; start?: GoogleDate; end?: GoogleDate;
  recurrence?: string[]; visibility?: string; transparency?: string; eventType?: string;
  outOfOfficeProperties?: { autoDeclineMode?: string };
  conferenceData?: ConferenceData;
  htmlLink?: string; colorId?: string; organizer?: GooglePerson; creator?: GooglePerson;
  reminders?: { useDefault?: boolean; overrides?: GoogleReminder[] };
  attendees?: GoogleAttendee[]; attendeesOmitted?: boolean; hangoutLink?: string; attachments?: GoogleAttachment[];
  guestsCanModify?: boolean; guestsCanInviteOthers?: boolean; guestsCanSeeOtherGuests?: boolean;
  /** A copy whose title, description, place, date, time and repetition no one can change. */
  locked?: boolean;
  extendedProperties?: { private?: { lifeCreation?: string; vidaCreation?: string } };
};
export type GoogleCalendar = {
  id: string; summary?: string; summaryOverride?: string; timeZone?: string; accessRole?: string; backgroundColor?: string; primary?: boolean;
  defaultReminders?: GoogleReminder[];
  conferenceProperties?: { allowedConferenceSolutionTypes?: string[] };
};

/** What the Life keeps on an entry from its Google event, for the screens. */
export type GoogleEventDetails = Pick<GoogleEvent, 'attendees' | 'attendeesOmitted' | 'organizer' | 'creator' | 'attachments' | 'htmlLink' | 'eventType' | 'outOfOfficeProperties'
  | 'guestsCanModify' | 'guestsCanInviteOthers' | 'guestsCanSeeOtherGuests' | 'locked'> & {
  reminders: GoogleReminder[];
  usesDefaultReminders: boolean;
  color?: string;
  colorId?: string;
  conference?: NonNullable<GoogleEvent['conferenceData']>['entryPoints'];
};

export type GoogleReminders = { useDefault: boolean; overrides?: GoogleReminder[] };
/** Google's own fields of an event; `null` clears one, as Google's PATCH expects. */
export type GoogleWhen = { date?: string | null; dateTime?: string | null; timeZone?: string | null };
export type GoogleEventFields = { summary?: string; description?: string; location?: string; start?: GoogleWhen; end?: GoogleWhen; recurrence?: string[];
  attendees?: GoogleAttendee[];
  /** With only the user's own attendee entry: Google then changes just the user's answer. */
  attendeesOmitted?: boolean;
  transparency?: 'opaque' | 'transparent'; visibility?: 'default' | 'private' | 'public';
  /** null removes the video call. */
  conferenceData?: null;
  guestsCanModify?: boolean; guestsCanInviteOthers?: boolean; guestsCanSeeOtherGuests?: boolean };
/** A change waiting to reach Google, kept on the entry until Google confirms it. */
export type GooglePush = { fields?: GoogleEventFields; reminders?: GoogleReminders; colorId?: string | null; problem?: string; blocked?: boolean;
  /** Google e-mails the guests about this change, as when "Send" is chosen in Google Agenda. */
  notify?: boolean };
export type GooglePushJob = { entryId: string; eventId: string; body: GoogleEventFields & Pick<GooglePush, 'reminders' | 'colorId'>; notify?: boolean };
