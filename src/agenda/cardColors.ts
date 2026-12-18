const hex = (color: string) => {
  const value = color.trim().replace('#', '');
  const full = value.length === 3 ? value.split('').map(digit => digit + digit).join('') : value.slice(0, 6);
  const number = Number.parseInt(full, 16);
  return Number.isNaN(number) || full.length !== 6 ? undefined : [number >> 16 & 255, number >> 8 & 255, number & 255];
};

/** Mixes a color into the background, as calendar apps soften event colors in dark mode. */
export function blendColor(color: string, base: string, amount: number) {
  const top = hex(color); const bottom = hex(base);
  if (!top || !bottom) return color;
  return `#${top.map((channel, index) => Math.round(channel * amount + bottom[index] * (1 - amount)).toString(16).padStart(2, '0')).join('')}`;
}

/** Dark or white text, whichever reads better on the card color. */
export function readableText(background: string) {
  const rgb = hex(background);
  if (!rgb) return '#ffffff';
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#14161a' : '#ffffff';
}

/** The user's answer to an invitation, as Google Agenda shows it on the card; none for an event without guests or one the user organizes. */
export type InviteResponse = 'accepted' | 'declined' | 'tentative' | 'needsAction';
export function inviteResponse(details: { attendees?: { self?: boolean; organizer?: boolean; responseStatus?: string }[] } | undefined): InviteResponse | undefined {
  const self = details?.attendees?.find(person => person.self);
  if (!self || self.organizer) return;
  const answer = self.responseStatus;
  return answer === 'accepted' || answer === 'declined' || answer === 'tentative' ? answer : 'needsAction';
}

/**
 * How a card looks, as in Google Agenda: accepted (or no invitation) filled with the color; not answered only the border;
 * declined the border and the title struck through; maybe filled with diagonal stripes.
 */
export function cardLook(color: string, background: string, light: boolean, response?: InviteResponse) {
  const fill = blendColor(color, background, light ? 0.92 : 0.78);
  if (response === 'needsAction' || response === 'declined') {
    return { fill: background, text: blendColor(color, light ? '#000000' : '#ffffff', 0.75), border: color, struck: response === 'declined' };
  }
  return { fill, text: readableText(fill), border: undefined, struck: false, stripes: response === 'tentative' ? blendColor(fill, background, 0.55) : undefined };
}
