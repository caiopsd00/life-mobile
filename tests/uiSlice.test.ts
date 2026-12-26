import { afterEach, expect, it, vi } from 'vitest';
import { onceUnwatched, screenWatched, uiSlice } from '../core/shared/uiSlice';

afterEach(() => { screenWatched(true); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('com a tela apagada, a leitura longa segue até o fim, mesmo a que já esperava um temporizador que o Android não chama mais', async () => {
  // Timers that never fire, as Android's while the app is behind.
  vi.useFakeTimers();
  const steps: string[] = [];
  const slice = uiSlice(0);
  const work = (async () => { for (const step of ['um', 'dois', 'três']) { if (slice.due()) await slice.pause(); steps.push(step); } })();
  await Promise.resolve();
  expect(steps).toEqual([]);
  screenWatched(false);
  await work;
  expect(steps).toEqual(['um', 'dois', 'três']);
  expect(vi.getTimerCount()).toBe(0);
  // Back in front, it gives way to the interface again.
  screenWatched(true);
  const waiting = slice.pause();
  expect(vi.getTimerCount()).toBe(1);
  vi.runAllTimers();
  await waiting;
});

it('no celular, a leitura longa segue assim que a tela não tem o que fazer, sem esperar o próximo quadro', async () => {
  vi.useFakeTimers();
  const rested: (() => void)[] = [];
  const cancel = vi.fn();
  vi.stubGlobal('requestIdleCallback', (job: () => void) => rested.push(job));
  vi.stubGlobal('cancelIdleCallback', cancel);
  const slice = uiSlice();
  const waiting = slice.pause();
  expect([rested.length, vi.getTimerCount()]).toEqual([1, 0]);
  rested[0]!();
  await waiting;
  const left = slice.pause();
  screenWatched(false);
  await left;
  expect(cancel).toHaveBeenCalledWith(2);
});

it('o que esperava a tela descansar sai uma vez só quando o app vai para trás, na hora se ele já foi, e nunca depois de cancelado', () => {
  const [plan, given] = [vi.fn(), vi.fn()];
  onceUnwatched(plan);
  onceUnwatched(given)();
  screenWatched(false);
  screenWatched(false);
  onceUnwatched(plan);
  expect([plan.mock.calls.length, given.mock.calls.length]).toEqual([2, 0]);
});
