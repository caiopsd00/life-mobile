import { expect, it } from 'vitest';
import { blendColor, cardLook, contrast, inviteResponse, readableContrast, washLook } from '../src/agenda/cardColors';
import { googleEventColors } from '../core/googleCalendar/update';
import { colors } from '../core/model';

const invite = (responseStatus?: string, organizer = false) => ({ attendees: [{ self: true, organizer, responseStatus }, { responseStatus: 'accepted' }] });

it('lê a minha resposta ao convite; sem convidados ou como organizador não há resposta a mostrar', () => {
  expect([invite('accepted'), invite('declined'), invite('tentative'), invite('needsAction'), invite(undefined), invite('needsAction', true), undefined, { attendees: [] }]
    .map(inviteResponse)).toEqual(['accepted', 'declined', 'tentative', 'needsAction', 'needsAction', undefined, undefined, undefined]);
});

it('desenha como o Google Agenda: sim cheio, sem resposta só a borda, não com a borda e o nome riscado, talvez com listras', () => {
  const look = (response?: Parameters<typeof cardLook>[3]) => cardLook('#039be5', '#ffffff', true, response);
  expect(look()).toEqual(look('accepted'));
  expect(look('accepted')).toMatchObject({ border: undefined, struck: false, stripes: undefined });
  expect(look('needsAction')).toMatchObject({ fill: '#ffffff', border: '#039be5', struck: false });
  expect(look('declined')).toMatchObject({ fill: '#ffffff', border: '#039be5', struck: true });
  expect(look('tentative')).toMatchObject({ fill: look('accepted').fill, border: undefined, stripes: expect.any(String) });
  expect(look('tentative').stripes).not.toBe(look('accepted').fill);
});

it('escolhe a letra que se lê melhor em qualquer cor, também no finalizado, no talvez e nos blocos claros', () => {
  expect(contrast('#ffffff', '#000000')).toBeCloseTo(21);
  expect(contrast('#ffffff', '#777777')).toBeCloseTo(4.48, 2);
  // Every color of the app, and tones between black and white, as an agenda read from Google may have any.
  const tones = Array.from({ length: 64 }, (_, i) => `#${(i * 4).toString(16).padStart(2, '0').repeat(3)}`);
  const all = [...colors, ...googleEventColors.map(item => item.color), ...tones];
  const themes = [{ light: true, background: '#f3f5f2', surface: '#ffffff', text: '#17181a', muted: '#5c5e62' }, { light: false, background: '#151719', surface: '#202327', text: '#f2f2f3', muted: '#aeb6bf' }];
  const hard = themes.flatMap(theme => all.flatMap(color => {
    const cards = [undefined, 'accepted', 'tentative', 'needsAction', 'declined'] as const;
    const looks = cards.flatMap(response => [false, true].map(done => cardLook(color, theme.background, theme.light, response, done)));
    const washes = [theme.background, theme.surface].flatMap(under => [0.09, 0.18, 0.19, 0.27].map(amount => ({ ...washLook(color, amount, theme), fill: blendColor(color, under, amount) })));
    return [...looks.flatMap(({ fill, text, stripes }) => [contrast(text, fill), ...(stripes ? [contrast(text, stripes)] : [])]),
      ...washes.flatMap(({ fill, text, soft }) => [contrast(text, fill), contrast(soft, fill)])].filter(value => value < readableContrast).map(value => [color, value]);
  }));
  expect(hard).toEqual([]);
});
