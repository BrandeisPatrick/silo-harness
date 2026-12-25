// How long a run has worked. Time in which nothing of it works does not count: it waits for a person or a free place,
// the app is closed, or the Mac sleeps. (A clock that is only read at both ends would count the night a laptop slept.)

/** How often it looks, and the most it takes a look later than that for work */
const LOOK_MS = 5000;
const LATE_MS = 15_000;

export class WorkClock {
  private last: number | null = null;
  private timer: NodeJS.Timeout | null = null;

  /** `left`: how long until something has to happen (a limit), or null; `look`: called then, and every few seconds */
  constructor(
    private sum: number,
    private readonly now: () => number,
    private readonly left: () => number | null,
    private readonly look: () => void,
  ) {}

  ms(): number {
    return this.sum + (this.last === null ? 0 : Math.min(Math.max(0, this.now() - this.last), LATE_MS));
  }

  run(on: boolean): void {
    if (on === (this.last !== null)) return;
    this.sum = this.ms();
    this.last = on ? this.now() : null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (on) this.wait();
  }

  private wait(): void {
    const left = this.left();
    this.timer = setTimeout(() => {
      this.sum = this.ms();
      this.last = this.now();
      this.wait();
      this.look();
    }, left === null ? LOOK_MS : Math.max(20, Math.min(LOOK_MS, left)));
    this.timer.unref?.();
  }
}
