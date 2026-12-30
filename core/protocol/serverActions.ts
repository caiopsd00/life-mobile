/** What only the side that keeps a record can do to it at once, by the name of what does it there. */
export type ServerAction = 'sendQueuedGoogleCreation' | 'removeGoogleEvent' | 'moveGoogleEventToAgenda' | 'createMeetForGoogleEvent' | 'stopGoogleCreation';

/** How long what cannot be done twice waits to hear whether the other device did it first. */
export const hearsFirst = 8000;

/** The Life's server, as the phone asks it for something that cannot wait. What waits here goes first, and what came of it is here at the end. */
export type LifeServer = {
  run<T>(action: ServerAction, ...args: unknown[]): Promise<T>;
  /** Where the server keeps the Life, goes on with it for at most this long and never fails; tells whether something came that Android has no plan of yet. */
  catchUp(limit: number): Promise<boolean>;
  /** A plan of alerts begins to be made from what is here; what this gives is called once Android has it. */
  planning(): () => void;
};
