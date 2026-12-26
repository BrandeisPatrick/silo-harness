// What a command prints while it runs, for its row in the window (tools/running.ts keeps it): the last lines, a few times
// a second, and nothing for a command that is over in a moment. Once it has run for a while its row offers to put it in
// the background. None of it is kept: the call's result is what the session stores, as before.
//
// A hook that waits for the call's result may take something out of it (tool-run.ts). Then nobody sees the output
// before the hook did, so the row shows none while the command runs, and it stays with its call.

import type { AgentEvent } from '../../shared/types';
import type { FireContext, HookEngine } from '../hooks';
import { type LiveRun, OutputTail } from '../tools';

/** A command that ends before this shows nothing of what it prints */
const FIRST_MS = 1000;
const EVERY_MS = 300;
/** From then on the row offers to put it in the background */
const LEAVE_MS = 3000;
/** Of the output: what an opened row shows */
const LINES = 300;
const CHARS = 24_000;

export class LiveOutput {
  private timer: NodeJS.Timeout | undefined;
  private leave: (() => void) | undefined;
  /** What the row was last told */
  private told = { text: '', background: false };

  constructor(
    private readonly id: string,
    private readonly emit: (ev: AgentEvent) => void,
  ) {}

  /** A run of the command begins (after a block in the sandbox there is a second one) */
  run(leave?: () => void): LiveRun {
    clearInterval(this.timer);
    const tail = new OutputTail();
    const startedAt = Date.now();
    let fresh = this.told.text !== '';
    this.leave = leave;
    const timer = setInterval(() => {
      const ran = Date.now() - startedAt;
      const background = !!leave && ran >= LEAVE_MS;
      if (ran < FIRST_MS || (!fresh && background === this.told.background)) return;
      fresh = false;
      this.tell(tail.last(LINES, CHARS), background);
    }, EVERY_MS);
    this.timer = timer.unref();
    return {
      push: (text) => {
        fresh = true;
        tail.push(text);
      },
      over: () => {
        clearInterval(timer);
        this.leave = undefined;
        // (a card may come before the call ends: nothing runs then that could go on)
        if (this.told.background) this.tell(this.told.text, false);
      },
    };
  }

  /** The user puts the command in the background; false when nothing runs that can go on alone */
  toBackground(): boolean {
    const go = this.leave;
    go?.();
    return !!go;
  }

  private tell(text: string, background: boolean): void {
    this.told = { text, background };
    this.emit({ type: 'tool_output', id: this.id, text, ...(background ? { background } : {}) });
  }
}

/** Whether a hook that is waited for looks at this call's result, and may put something else in its place */
export function resultIsHooked(engine: HookEngine | null, call: Pick<FireContext, 'cwd' | 'match' | 'tool'>): boolean {
  try {
    return !!engine && (engine.asked('PostToolUse', call).waited > 0 || engine.asked('PostToolUseFailure', call).waited > 0);
  } catch {
    return true;
  }
}
