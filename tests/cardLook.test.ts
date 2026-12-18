import { expect, it } from 'vitest';
import { cardLook, inviteResponse } from '../src/agenda/cardColors';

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
