// A command while it runs: the last of what it prints, for its row, and what it takes to go on without the call that
// started it (shell.ts starts it, terminal-manager.ts gives it a tab when the user puts it in the background).

/** Kept of what a command prints, for its row and for the tab it may go on in */
const KEPT = 64 * 1024;

/** The end of a stream of text. Only the end is kept, so a command that prints megabytes costs no more than one that prints a page. */
export class OutputTail {
  private kept = '';

  push(text: string): void {
    this.kept += text;
    if (this.kept.length > 2 * KEPT) this.kept = this.kept.slice(-KEPT);
  }

  /** Its last lines, whole ones: at most `lines` of them and `chars` characters */
  last(lines: number, chars: number): string {
    let from = Math.max(0, this.kept.length - chars);
    if (from > 0) from = this.kept.indexOf('\n', from) + 1 || from;
    let at = this.kept.endsWith('\n') ? this.kept.length - 1 : this.kept.length;
    for (let n = 0; n < lines && at > from; n++) at = this.kept.lastIndexOf('\n', at - 1);
    return this.kept.slice(Math.max(from, at + 1));
  }

  all(): string {
    return this.kept.slice(-KEPT);
  }
}

/** Where a run of a command puts what it prints while it runs (ToolContext.live) */
export interface LiveRun {
  push(text: string): void;
  /** The run ended, or it goes on in a tab */
  over(): void;
}

/** A command that goes on after its call, for whoever takes it over */
export interface RunningCommand {
  pid: number;
  startedAt: number;
  /** The last of what it printed so far, both streams as they came */
  printed: string;
  /** Gets what it prints from now on */
  onData(take: (text: string) => void): void;
  onExit(told: (code: number) => void): void;
  /** To the command and everything it started */
  signal(sig: NodeJS.Signals): void;
}
