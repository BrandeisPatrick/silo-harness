// What the user typed for a session and no model has got yet: the chat bar's draft (text and images), and the messages
// that were sent and did not arrive (queued when the run ended, refused by a hook, on their way when the app was closed).
// Kept in files beside the sessions, so a switch, a reload, a crash or a quit loses none of it. The images have a
// file of their own: it is written when they change, not with every word.

import fs from 'node:fs';
import path from 'node:path';
import type { Draft, ImageAttachment, QueuedMessage } from '../../shared/types';
import { writeJsonAtomic } from '../platform';
import { clip, type Session, type SessionStore } from './sessions';

type Part = 'text' | 'images' | 'unsent';

/** A message that was started or queued is mostly with the model within this time: then it is never written */
const WRITE_AFTER_MS = 50;

export class DraftStore {
  /** Messages under way or undelivered, by session, as read from or on their way to the files */
  private readonly unsentOf = new Map<string, QueuedMessage[]>();
  /** The ones that a run holds: queued, or its hooks look at them (gone with the app, and then they are undelivered) */
  private readonly underway = new Set<string>();
  private readonly toWrite = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly dir: string,
    private readonly store: SessionStore,
    /** What the session list shows of a draft changed */
    private readonly listChanged: () => void = () => undefined,
  ) {
    store.onMutation((s, op) => {
      if (op.kind !== 'delete') return;
      this.unsentOf.delete(s.id);
      this.toWrite.delete(s.id);
      for (const part of ['text', 'images', 'unsent'] as const) fs.rmSync(this.file(s.id, part), { force: true });
    });
    const known = new Set(this.names().map((f) => f.slice(0, f.indexOf('.'))));
    for (const s of store.all()) if (known.has(s.id) || s.drafted) this.mark(s);
  }

  get(id: string): Draft {
    return { text: this.read<string>(id, 'text') ?? '', images: this.read<ImageAttachment[]>(id, 'images') ?? [] };
  }

  /** Messages of the session that did not reach the agent, oldest first */
  unsent(id: string): QueuedMessage[] {
    return this.held(id).filter((m) => !this.underway.has(m.id));
  }

  private held(id: string): QueuedMessage[] {
    let list = this.unsentOf.get(id);
    if (!list) {
      list = this.read<QueuedMessage[]>(id, 'unsent') ?? [];
      this.unsentOf.set(id, list);
    }
    return list;
  }

  /** `images` unset: as they were; `taken`: unsent messages that are part of this draft now */
  save(id: string, draft: { text: string; images?: ImageAttachment[] }, taken: string[] = []): void {
    this.write(id, 'text', draft.text || undefined);
    if (draft.images) this.write(id, 'images', draft.images.length ? draft.images : undefined);
    // After the draft that has them: a crash in between leaves them twice, never nowhere
    if (taken.length) {
      this.setHeld(id, this.held(id).filter((m) => !taken.includes(m.id)));
      this.flush();
    }
    this.changed(id);
  }

  /** Keeps a message until it is with the model (release) or back in the chat bar (save). `underway`: a run holds it */
  hold(id: string, m: QueuedMessage, underway = false): void {
    if (underway) this.underway.add(m.id);
    // Sent again (the phone has its own copy to send): the new one stands for the one that did not arrive
    const again = (x: QueuedMessage): boolean => underway && x.text === m.text && !this.underway.has(x.id);
    this.setHeld(id, [...this.held(id).filter((x) => x.id !== m.id && !again(x)), m]);
    if (!underway) this.changed(id);
  }

  /** The agent has it, or the user took it back */
  release(id: string, messageId: string): void {
    this.underway.delete(messageId);
    const list = this.held(id);
    if (!list.some((m) => m.id === messageId)) return;
    this.setHeld(id, list.filter((m) => m.id !== messageId));
    this.changed(id);
  }

  /** The run that held it ended without it: it is undelivered from now on. False: not one of the user's messages */
  dropped(id: string, messageId: string): boolean {
    if (!this.underway.delete(messageId)) return false;
    this.changed(id);
    return true;
  }

  /** Writes what still waits to be written (the app quits) */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const id of [...this.toWrite]) {
      this.toWrite.delete(id);
      const list = this.unsentOf.get(id) ?? [];
      this.write(id, 'unsent', list.length ? list : undefined);
      // A first message that its hooks look at: without the session's file nobody would find it after a crash
      const s = this.store.get(id);
      if (s) this.store.keep(s, list.length > 0);
    }
  }

  private setHeld(id: string, list: QueuedMessage[]): void {
    this.unsentOf.set(id, list);
    this.toWrite.add(id);
    this.timer ??= setTimeout(() => this.flush(), WRITE_AFTER_MS);
    this.timer.unref();
  }

  private changed(id: string): void {
    const s = this.store.get(id);
    if (s) this.mark(s);
  }

  /** What the session list shows of it: the first words. A session without a message is only listed, and only kept, for them. */
  private mark(s: Session): void {
    const text = [this.read<string>(s.id, 'text') ?? '', ...this.unsent(s.id).map((m) => m.text)].map((t) => t.replace(/\s+/g, ' ').trim()).find(Boolean);
    const line = text ? clip(text, 48) : this.read(s.id, 'images') || this.unsent(s.id).length ? 'Image' : undefined;
    if (line === s.drafted) return;
    this.store.setDrafted(s, line);
    if (this.held(s.id).length) this.store.keep(s, true);
    this.listChanged();
  }

  private names(): string[] {
    try {
      return fs.readdirSync(this.dir);
    } catch {
      return [];
    }
  }

  private file(id: string, part: Part): string {
    return path.join(this.dir, `${path.basename(id)}.${part}.json`);
  }

  private read<T>(id: string, part: Part): T | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(id, part), 'utf8')) as T;
    } catch {
      return undefined;
    }
  }

  private write(id: string, part: Part, value: unknown): void {
    if (!this.store.get(id)) return; // deleted meanwhile
    try {
      if (value === undefined) fs.rmSync(this.file(id, part), { force: true });
      else writeJsonAtomic(this.file(id, part), value);
    } catch (err) {
      console.warn('[drafts] not written:', err);
    }
  }
}
