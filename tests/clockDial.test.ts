import { expect, it } from 'vitest';
import { dialValue } from '../src/ui/clockDial';

const rings = { outer: 100, inner: 62 };
// A point on the face at a given minute (0 at the top, clockwise).
const at = (minute: number, radius = 100) => {
  const angle = minute * 2 * Math.PI / 60;
  return [Math.sin(angle) * radius, -Math.cos(angle) * radius] as const;
};

it('no relógio, o toque cai nas marcas de 5 minutos e só o arraste alcança os minutos entre elas', () => {
  expect(dialValue(...at(3), rings, false, true)).toBe(5);
  expect(dialValue(...at(2), rings, false, true)).toBe(0);
  expect(dialValue(...at(58), rings, false, true)).toBe(0);
  expect(dialValue(...at(3), rings, false, false)).toBe(3);
  // Hours use two rings: the inner one holds 12 to 23.
  expect(dialValue(...at(15), rings, true, true)).toBe(3);
  expect(dialValue(...at(15, 62), rings, true, true)).toBe(15);
  expect(dialValue(1, 1, rings, false, true)).toBeUndefined();
});
