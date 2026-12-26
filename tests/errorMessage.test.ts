import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { errorMessage, ownMessage } from '../core/shared/text';

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });

it('diz em português o que houve e o que fazer, sem mostrar o texto técnico do Android, do banco ou da rede', () => {
  const technical: [unknown, string][] = [
    [coded('ERR_INTERNAL_SQLITE_ERROR', "Call to function 'NativeStatement.runAsync' has been rejected.\n→ Caused by: Error code 13: database or disk is full"), 'O celular está sem espaço: libere um pouco e tente de novo.'],
    [new Error('write failed: ENOSPC (No space left on device)'), 'O celular está sem espaço: libere um pouco e tente de novo.'],
    [new TypeError('Network request failed'), 'Confira a internet e tente de novo.'],
    [new DOMException('This operation was aborted', 'AbortError'), 'Confira a internet e tente de novo.'],
    [coded('ERR_KEY_CHAIN', 'Não é possível usar a chave: Keystore operation failed'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new Error('UNIQUE constraint failed: entries.id'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new Error('For WEEKLY recurrences neither BYMONTHDAY nor BYYEARDAY may appear'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new Error('Exception in HostFunction: com.example.module.Failure: OS error e:12'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new Error('callback requested query abort'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new SyntaxError('Unexpected token < in JSON at position 0'), 'Tente de novo. Se continuar, feche e abra o Life.'],
    [new Error(), 'Tente de novo. Se continuar, feche e abra o Life.'],
    ['falhou', 'Tente de novo. Se continuar, feche e abra o Life.'],
  ];
  for (const [error, next] of technical) expect(errorMessage(error, 'Não foi possível salvar.')).toBe(`Não foi possível salvar. ${next}`);
});

it('mostra como está toda mensagem escrita pelo Life, também as do módulo do Google', () => {
  expect(errorMessage(coded('ERR_GOOGLE_TIMEOUT', 'O Google demorou para responder. Confira a internet e tente de novo.'), 'Falhou.')).toBe('O Google demorou para responder. Confira a internet e tente de novo.');
  // The page that checks the password has its own errors, which never leave it.
  const written = globSync(['{src,core}/**/*.{ts,tsx}', 'modules/*/android/src/main/**/*.kt']).filter(file => !file.endsWith('passwordCrypto.ts')).flatMap(file =>
    [...readFileSync(file, 'utf8').matchAll(/(?:new \w*(?:Error|Validation|Answer)|fail|promise\.reject)\((?:[\w, ]*"[A-Z_]+", )?(['"`])((?:(?!\1).)+)\1/g)].map(match => match[2]!));
  expect(written.length).toBeGreaterThan(150);
  expect(written.filter(message => !ownMessage(new Error(message)))).toEqual([]);
});
