/** Google Calendar's records, with the fields the Life asks for. */

export type GoogleDate = { date?: string; dateTime?: string; timeZone?: string };
export type GoogleReminder = { method?: string; minutes?: number };
export type GoogleAttendee = {
  email?: string; displayName?: string; organizer?: boolean; self?: boolean; optional?: boolean; resource?: boolean; responseStatus?: string; comment?: string;
  /** How many people the guest brings along. */
  additionalGuests?: number;
};
export type GoogleAttachment = { fileUrl?: string; title?: string; mimeType?: string };
export type GooglePerson = { email?: string; displayName?: string; self?: boolean };
export type ConferenceData = {
  createRequest?: { requestId?: string; conferenceSolutionKey?: { type: string }; status?: { statusCode?: string } };
  conferenceSolution?: { key?: { type?: string }; name?: string; iconUri?: string };
  entryPoints?: { entryPointType?: string; uri?: string; label?: string; pin?: string; accessCode?: string; meetingCode?: string; passcode?: string; password?: string }[];
  conferenceId?: string; signature?: string; notes?: string;
};
export type GoogleEvent = {
  id: string; etag?: string; iCalUID?: string; status?: string; recurringEventId?: string; originalStartTime?: GoogleDate;
  summary?: string; description?: string; location?: string; start?: GoogleDate; end?: GoogleDate;
  recurrence?: string[]; visibility?: string; transparency?: string; eventType?: string;
  outOfOfficeProperties?: { autoDeclineMode?: string; declineMessage?: string };
  /** What Google keeps for these types of event; the Life only carries it along. */
  focusTimeProperties?: object; workingLocationProperties?: object;
  conferenceData?: ConferenceData;
  htmlLink?: string; colorId?: string; organizer?: GooglePerson; creator?: GooglePerson;
  reminders?: { useDefault?: boolean; overrides?: GoogleReminder[] };
  attendees?: GoogleAttendee[]; attendeesOmitted?: boolean; hangoutLink?: string; attachments?: GoogleAttachment[];
  guestsCanModify?: boolean; guestsCanInviteOthers?: boolean; guestsCanSeeOtherGuests?: boolean;
  /** A copy whose title, description, place, date, time and repetition no one can change. */
  locked?: boolean;
  /** The page the event was made from. */
  source?: { url?: string; title?: string };
  anyoneCanAddSelf?: boolean;
  /** What other apps keep in the event, besides the Life's own mark on the ones it created. */
  extendedProperties?: { private?: { lifeCreation?: string; vidaCreation?: string; [name: string]: string | undefined }; shared?: Record<string, string> };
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
  /** The description with Google's formatting, when it has any: the entry itself has only the text. */
  description?: string;
};

export type GoogleReminders = { useDefault: boolean; overrides?: GoogleReminder[] };
/** Google's own fields of an event; `null` clears one, as Google's PATCH expects. */
export type GoogleWhen = { date?: string | null; dateTime?: string | null; timeZone?: string | null };
export type GoogleEventFields = { summary?: string; description?: string; location?: string; start?: GoogleWhen; end?: GoogleWhen; recurrence?: string[];
  transparency?: 'opaque' | 'transparent'; visibility?: 'default' | 'private' | 'public';
  /** null removes the video call. */
  conferenceData?: null;
  guestsCanModify?: boolean; guestsCanInviteOthers?: boolean; guestsCanSeeOtherGuests?: boolean };
/**
 * What the user changed in an event's guests: who came in, who went out, who became optional or not, and the user's own
 * answer. The list goes to Google over the one it has by then, so an answer or a guest that arrived meanwhile stays.
 */
export type GoogleGuestChange = { add?: string[]; remove?: string[]; optional?: Record<string, boolean>;
  answer?: Pick<GoogleAttendee, 'email' | 'responseStatus' | 'comment'> };
/** A change waiting to reach Google, kept on the entry until Google confirms it. */
export type GooglePush = { fields?: GoogleEventFields; reminders?: GoogleReminders; colorId?: string | null; guests?: GoogleGuestChange;
  problem?: string; blocked?: boolean;
  /** Google e-mails the guests about this change, as when "Send" is chosen in Google Agenda. */
  notify?: boolean;
  /** The new parts of a series split in the Life: its end only goes to Google after they are there. */
  after?: string[];
  /** An occurrence of a repetition that was taken back before Google was known to have it. */
  orphan?: boolean;
  /** The agenda it was moving to when Google's answer got lost: the next sync looks for it there. */
  moving?: string };
export type GooglePushJob = { entryId: string; eventId: string;
  body: GoogleEventFields & Pick<GooglePush, 'reminders' | 'colorId'> & {
    attendees?: GoogleAttendee[];
    /** With only the user's own attendee entry: Google then changes just the user's answer. */
    attendeesOmitted?: boolean;
  };
  /** The change this request was made from, to tell whether the user changed the event again before Google answered. */
  change: string; notify?: boolean;
  /** The occurrences Google keeps apart that have to go before their series, whose new time would change Google's name for them. */
  after?: string[] };
