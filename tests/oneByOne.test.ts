import { expect, it } from 'vitest';
import { oneByOne } from '../core/shared/oneByOne';

it('novidades seguidas não empilham: uma por vez, e a última com tudo o que chegou, mesmo depois de uma falha', async () => {
  let news = 0;
  let running = 0;
  const seen: number[] = [];
  const bringIn = oneByOne(async () => {
    expect(++running).toBe(1);
    const found = news;
    await new Promise(resolve => { setTimeout(resolve, 5); });
    running--;
    seen.push(found);
    if (found === 1) throw new Error('Falhou');
  });
  const arrive = () => { news++; return bringIn(); };
  await Promise.all([arrive(), arrive(), arrive()]);
  expect(seen).toEqual([1, 3]);
  await arrive();
  expect(seen).toEqual([1, 3, 4]);
});
