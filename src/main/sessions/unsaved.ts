// Sessions whose file could not be written: a full disk, a folder that cannot be written to. A save never throws, since
// what saves (a run that starts or ends, a rename, a task list) has its own work to finish: the session stays in memory,
// whoever listens is told once, and it is written again until that works.

import type { Session } from './sessions';

const FIRST_WAIT_MS = 5_000;
const MAX_WAIT_MS = 60_000;

/** A session could not be saved (why, in the user's words), or is on disk again (null) */
export type SavedListener = (session: Session, problem: string | null) => void;

const FULL = new Set(['ENOSPC', 'EDQUOT']);
const NO_FOLDER = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR', 'EEXIST']);

function whyNot(err: unknown): string {
  const code = String((err as { code?: unknown } | null)?.code);
  if (FULL.has(code)) return 'the disk is full';
  if (NO_FOLDER.has(code)) return 'its folder cannot be written to';
  return err instanceof Error ? err.message : String(err);
}

export class Unsaved {
  private readonly sessions = new Map<string, Session>();
  private readonly listeners = new Set<SavedListener>();
  private timer: NodeJS.Timeout | null = null;
  private wait: number;

  /** `save` writes a session once more (SessionStore.save) */
  constructor(private readonly save: (s: Session) => void, private readonly firstMs = FIRST_WAIT_MS) {
    this.wait = firstMs;
  }

  on(cb: SavedListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  failed(s: Session, err: unknown): void {
    const first = !this.sessions.has(s.id);
    this.sessions.set(s.id, s);
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.wait = Math.min(MAX_WAIT_MS, this.wait * 2);
      this.saveAll();
    }, this.wait).unref();
    if (!first) return;
    console.warn(`[sessions] could not save ${s.id}: ${err instanceof Error ? err.message : String(err)}`);
    this.tell(s, whyNot(err));
  }

  written(s: Session): void {
    if (!this.forget(s.id)) return;
    this.tell(s, null);
  }

  /** True when the session was waiting to be saved. */
  forget(id: string): boolean {
    const was = this.sessions.delete(id);
    if (was && !this.sessions.size) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.wait = this.firstMs;
    }
    return was;
  }

  /** Tries every one of them now (the wait is over, or the app quits). */
  saveAll(): void {
    for (const s of [...this.sessions.values()]) this.save(s);
  }

  private tell(s: Session, problem: string | null): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(s, problem);
      } catch (err) {
        console.warn('[sessions] a listener failed:', err);
      }
    }
  }
}
