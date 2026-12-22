/** §553: time in the failure simulator. Every timer of every simulated device waits in one queue, so an hour passes in
 * milliseconds and the same seed always gives the same order. */

interface Timer {
  id: number;
  at: number;
  owner: Owner;
  run: () => void;
}

/** Whose timers these are. Once `alive` is false none of them runs any more: that is how a device is killed. */
export interface Owner {
  alive: boolean;
}

export interface Timers {
  setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => number;
  clearTimeout: (id?: number) => void;
  setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => number;
  clearInterval: (id?: number) => void;
}

/** Runs everything that is ready now: promise callbacks, and what they start. */
// @ts-expect-error setImmediate is Node's, and there are no type definitions for Node here
const drain = () => new Promise<void>((r) => setImmediate(r));

export class SimClock {
  private queue: Timer[] = [];
  private nextId = 1;
  /** Timers run so far. */
  steps = 0;

  private slept = 0;

  constructor(public now: number) {}

  /** The time without the hours the computers slept: how long the apps had to save something. */
  get awake(): number {
    return this.now - this.slept;
  }

  /** Sorted by time, and by order of planning within the same millisecond. */
  private insert(t: Timer): void {
    let lo = 0;
    let hi = this.queue.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.queue[mid].at <= t.at) lo = mid + 1;
      else hi = mid;
    }
    this.queue.splice(lo, 0, t);
  }

  private cancel(id: number | undefined): void {
    const i = this.queue.findIndex((t) => t.id === id);
    if (i !== -1) this.queue.splice(i, 1);
  }

  timersFor(owner: Owner): Timers {
    const plan = (id: number, ms: number, run: () => void) =>
      this.insert({ id, at: this.now + Math.max(0, Number(ms) || 0), owner, run });
    const cancel = (id?: number) => this.cancel(id);
    return {
      setTimeout: (fn, ms = 0, ...args) => {
        const id = this.nextId++;
        plan(id, ms, () => fn(...args));
        return id;
      },
      clearTimeout: cancel,
      setInterval: (fn, ms = 0, ...args) => {
        const id = this.nextId++;
        const again = () =>
          plan(id, ms, () => {
            again();
            fn(...args);
          });
        again();
        return id;
      },
      clearInterval: cancel,
    };
  }

  /** Lets `ms` pass, running what comes due on the way. */
  async run(ms: number): Promise<void> {
    const end = this.now + ms;
    await drain();
    while (this.queue.length > 0 && this.queue[0].at <= end) {
      const t = this.queue.shift()!;
      if (!t.owner.alive) continue;
      this.now = Math.max(this.now, t.at);
      this.steps++;
      t.run();
      await drain();
    }
    this.now = Math.max(this.now, end);
  }

  /** The computers sleep for `ms`: nothing runs, and what was due meanwhile comes right after waking. */
  sleep(ms: number): void {
    this.now += ms;
    this.slept += ms;
  }
}
