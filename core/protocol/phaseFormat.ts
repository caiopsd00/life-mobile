/** What the server says to who asks for a step before its time. */
export const notReleased = 'Esta fase ainda não foi liberada.';
/** The button that has the phone and the server compared: the server only takes note, and the phone does it. */
export const compareNow = 'Conferir agora';

/** The steps of taking the Life to the server, as the server describes them to the phone. */
export type PhaseState = 'locked' | 'ready' | 'running' | 'checking' | 'done' | 'failed';
export type PhaseAction = {
  /** `copy` and `restore` are done by the phone, and so is choosing which side keeps each of the `agendas`; `server` asks the server to do it; `open` opens a page of Google. */
  kind: 'copy' | 'restore' | 'agendas' | 'server' | 'open';
  label: string;
  /** Asked before going on. */
  confirm?: string;
  url?: string;
};
/** What an agenda needs to go to the server: the accounts of Google it may change, and, while none can go, why. */
export type Passing = { accounts: string[]; wait?: string };
export type Phase = { id: number; title: string; text: string; state: PhaseState; note?: string; actions: PhaseAction[]; passing?: Passing };
