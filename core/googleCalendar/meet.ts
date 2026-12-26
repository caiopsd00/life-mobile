import type { ConferenceData, GoogleCalendar, GoogleEvent } from './types';

/** The video call of a Google event: whether the agenda allows one, how to ask for it and where it stands. */

export const allowsGoogleMeet = (calendar: GoogleCalendar) =>
  calendar.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') === true;

export const googleMeetRequest = (requestId: string): ConferenceData => ({
  createRequest: { requestId, conferenceSolutionKey: { type: 'hangoutsMeet' } },
});

export const googleVideoLink = (event: GoogleEvent) =>
  event.hangoutLink || event.conferenceData?.entryPoints?.find(point => point.entryPointType === 'video')?.uri;

export function googleMeetStatus(event: GoogleEvent): 'pending' | 'failure' | undefined {
  if (googleVideoLink(event)) return;
  const request = event.conferenceData?.createRequest;
  if (request) return request.status?.statusCode === 'failure' ? 'failure' : 'pending';
}
