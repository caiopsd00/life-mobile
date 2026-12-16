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
