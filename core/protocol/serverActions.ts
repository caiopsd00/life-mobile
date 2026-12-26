/** What only the side that keeps a record can do to it at once, by the name of what does it there. */
export type ServerAction = 'sendQueuedGoogleCreation' | 'removeGoogleEvent' | 'moveGoogleEventToAgenda' | 'createMeetForGoogleEvent' | 'stopGoogleCreation';

/** The Life's server, as the phone asks it for something that cannot wait. What waits here goes first, and what came of it is here at the end. */
export type LifeServer = { run<T>(action: ServerAction, ...args: unknown[]): Promise<T> };
