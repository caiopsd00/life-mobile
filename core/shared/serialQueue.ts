/** Runs what it is given one at a time, in order; a failure is only of who asked for it. */
export function serialQueue() {
  let tail = Promise.resolve();
  return function queue<T>(operation: () => Promise<T>) {
    const pending = tail.then(operation);
    tail = pending.then(() => undefined, () => undefined);
    return pending;
  };
}
