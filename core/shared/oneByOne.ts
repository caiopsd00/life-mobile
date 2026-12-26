/** Runs `job` once at a time: all that is asked while it runs is a single run after it, which finds everything as it is by then. */
export function oneByOne(job: () => Promise<void>) {
  let running: Promise<void> | undefined;
  let again = false;
  return function run(): Promise<void> {
    if (running) { again = true; return running; }
    return running = job().catch(() => undefined).then(() => {
      running = undefined;
      if (!again) return;
      again = false;
      return run();
    });
  };
}
