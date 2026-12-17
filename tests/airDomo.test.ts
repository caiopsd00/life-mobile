import { expect, it } from 'vitest';
import { panelAddress, samePanel } from '../src/airDomo/address';

it('aceita o endereço do painel só em https, com ou sem o https digitado', () => {
  expect(panelAddress(' macbook-domo.exemplo.ts.net ')).toBe('https://macbook-domo.exemplo.ts.net/');
  expect(panelAddress('https://macbook-domo.exemplo.ts.net/#welcome')).toBe('https://macbook-domo.exemplo.ts.net/');
  for (const wrong of ['', 'http://macbook-domo.exemplo.ts.net', 'https://user:senha@painel.ts.net', 'macbook', 'javascript:alert(1)']) expect(panelAddress(wrong)).toBeNull();
});

it('só as páginas do próprio painel abrem dentro do app', () => {
  const address = 'https://macbook-domo.exemplo.ts.net/';
  expect(samePanel(address, 'https://macbook-domo.exemplo.ts.net/?aviso=x#contact')).toBe(true);
  expect(samePanel(address, 'https://accounts.google.com/o/oauth2/v2/auth')).toBe(false);
  expect(samePanel(address, 'https://macbook-domo.exemplo.ts.net.outro.com/')).toBe(false);
});
