/** The steps of taking the Life to the server, as the server describes them to the phone. */
export type PhaseState = 'locked' | 'ready' | 'running' | 'checking' | 'done' | 'failed';
export type PhaseAction = {
  /** `copy` is done by the phone; `server` asks the server to do it; `open` opens a page of Google. */
  kind: 'copy' | 'server' | 'open';
  label: string;
  /** Asked before going on. */
  confirm?: string;
  url?: string;
};
export type Phase = { id: number; title: string; text: string; state: PhaseState; note?: string; actions: PhaseAction[] };
