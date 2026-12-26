import { errorMessage } from '../../core/shared/text';

/** The action of a step that is going on, or why the last one failed. */
type PhaseRun = { busy?: { phase: number; label: string }; problem?: string };

// Out of the screen, which closes and opens again while a copy is still being sent.
let run: PhaseRun = {};
const listeners = new Set<() => void>();
const set = (next: PhaseRun) => { run = next; for (const listener of listeners) listener(); };

export const currentPhaseRun = () => run;
/** Calls back at each change; returns how to stop. */
export function watchPhaseRun(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** One action at a time: asked for during another, it does nothing. A failure stays until the next action. */
export async function runPhaseAction(phase: number, job: (say: (label: string) => void) => Promise<unknown>) {
  if (run.busy) return;
  const say = (label: string) => set({ busy: { phase, label } });
  say('Preparando…');
  let problem: string | undefined;
  try { await job(say); } catch (reason) { problem = errorMessage(reason, 'Não consegui concluir. Nada foi mudado no Life.'); }
  set({ problem });
}
