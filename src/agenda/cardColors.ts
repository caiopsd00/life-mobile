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

function luminance(color: string) {
  const [r, g, b] = (hex(color) ?? [0, 0, 0]).map(channel => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** How far apart two colors are to the eye, from 1 to 21 (WCAG). */
export function contrast(a: string, b: string) {
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}
/** What small text needs to be read. White or pure black always gets there, on any color; a softer black would not. */
export const readableContrast = 4.5;

/**
 * The letters over a color: the ones the theme would use there, while they read well, or else white or black, whichever reads
 * better. On the few tones where both do, as a strong red, white is the easier one to the eye.
 */
export function readableText(fill: string, preferred?: string) {
  if (preferred && contrast(preferred, fill) >= readableContrast) return preferred;
  return contrast('#ffffff', fill) >= readableContrast ? '#ffffff' : '#000000';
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
 * declined the border and the title struck through; maybe filled with diagonal stripes. Finished, only the color fades:
 * the letters stay as easy to read.
 */
export function cardLook(color: string, background: string, light: boolean, response?: InviteResponse, done = false) {
  const shown = (tone: string) => done ? blendColor(tone, background, 0.5) : tone;
  if (response === 'needsAction' || response === 'declined') {
    return { fill: background, text: readableText(background), border: shown(color), struck: response === 'declined' };
  }
  const fill = shown(blendColor(color, background, light ? 0.92 : 0.78));
  const text = readableText(fill);
  // The stripes go away from the color of the letters, which read as well over them as over the rest.
  return { fill, text, border: undefined, struck: false,
    stripes: response === 'tentative' ? blendColor(fill, text === '#ffffff' ? '#000000' : '#ffffff', 0.7) : undefined };
}

/**
 * A light wash of the color, which lets what is under it show through, and the main and softer letters over it. They read well on
 * both tones a day may have: today and the weekend are on the `surface`, the others on the `background`, and a bar may cross them.
 */
export function washLook(color: string, amount: number, { background, surface, text, muted }: { background: string; surface: string; text: string; muted: string }) {
  const [onBackground, onSurface] = [blendColor(color, background, amount), blendColor(color, surface, amount)];
  const over = (letters: string) => contrast(letters, onBackground) >= readableContrast ? readableText(onSurface, letters) : readableText(onBackground);
  return { fill: `${color}${Math.round(amount * 255).toString(16).padStart(2, '0')}`, text: over(text), soft: over(muted) };
}
