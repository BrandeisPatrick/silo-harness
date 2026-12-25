// What the chat bar holds belongs to the session on screen: it goes away with it and comes back with it, and the main
// process keeps it on disk (src/main/sessions/drafts.ts), with every message that was sent and did not reach the agent.
// Those come back into the chat bar here, the next time their session is on screen.

import type { Draft, ImageAttachment, QueuedMessage } from '../../shared/types';
import { onPush, rpc } from '../rpc.js';
import type { AttachmentTray } from './attachments.js';

const SAVE_AFTER_MS = 300;

export interface DraftsOptions {
  input: HTMLTextAreaElement;
  tray: AttachmentTray;
  /** Puts messages after what the chat bar holds */
  fill(messages: Pick<QueuedMessage, 'text' | 'attachments'>[]): void;
  autosize(): void;
}

export type ComposerDrafts = ReturnType<typeof createDrafts>;

let made = 0;
/** An id for a message of this window */
export const messageId = (): string => `w-${Date.now().toString(36)}-${(made++).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function createDrafts({ input, tray, fill, autosize }: DraftsOptions) {
  /** The session the chat bar's content belongs to; '' until the first one is on screen */
  let owner = '';
  /** Between a switch and the new session's draft: what comes back for it meanwhile waits */
  let loading: QueuedMessage[] | null = null;
  let timer: number | undefined;
  let saved = { text: '', images: '' };
  /** Undelivered messages put into the chat bar: once each, and the main process is told with the draft that has them */
  const taken = new Set<string>();
  let untold: string[] = [];
  /** Messages under way from this window: not undelivered yet, whatever the main process keeps of them */
  const underway = new Set<string>();

  const idsOf = (images: ImageAttachment[]): string => images.map((a) => a.id).join(' ');
  const failed = (err: unknown): void => console.warn('[drafts]', err);

  function save(): void {
    window.clearTimeout(timer);
    timer = undefined;
    if (!owner || loading) return;
    const images = tray.items();
    const next = { text: input.value, images: idsOf(images) };
    if (next.text === saved.text && next.images === saved.images && !untold.length) return;
    void rpc('drafts.save', owner, { text: next.text, ...(next.images === saved.images ? {} : { images }) }, untold).catch(failed);
    saved = next;
    untold = [];
  }

  function putBack(messages: QueuedMessage[]): void {
    const fresh = messages.filter((m) => !taken.has(m.id));
    if (!fresh.length) return;
    for (const m of fresh) {
      taken.add(m.id);
      untold.push(m.id);
    }
    fill(fresh);
    save();
  }

  // A reload or a quit takes what was typed since the last save along
  window.addEventListener('pagehide', save);
  onPush('drafts:save', () => {
    save();
    void rpc('drafts.saved');
  });

  return {
    /** The chat bar's content changed */
    touch(): void {
      if (owner && !loading) timer ??= window.setTimeout(save, SAVE_AFTER_MS);
    },

    /** The session `id` comes on screen: what the chat bar holds stays with the one before. show() follows. */
    leave(id: string): void {
      save();
      const before = owner;
      const { rest } = tray.take();
      // Images still being made smaller go to the session they were given to
      if (before) void rest.then((images) => images.length && this.giveBack(before, { id: messageId(), text: '', attachments: images, createdAt: Date.now() }));
      input.value = '';
      owner = id;
      loading = [];
      autosize();
    },

    /** The draft of the session `leave` named, and what did not arrive there */
    show(id: string, kept: (Draft & { unsent: QueuedMessage[] }) | null): void {
      if (id !== owner || !loading) return;
      const waiting = [...(kept?.unsent ?? []).filter((m) => !underway.has(m.id)), ...loading];
      loading = null;
      // What was typed since the switch comes after the draft
      const typed = input.value;
      saved = { text: kept?.text ?? '', images: idsOf(kept?.images ?? []) };
      if (kept?.text) input.value = typed ? `${kept.text}\n${typed}` : kept.text;
      if (kept?.images.length) tray.restore(kept.images);
      input.setSelectionRange(input.value.length, input.value.length);
      autosize();
      putBack(waiting);
      save();
    },

    /** A message that did not reach the agent: into the chat bar when its session is on screen, else kept for when it is */
    giveBack(session: string, m: QueuedMessage): void {
      underway.delete(m.id);
      if (session !== owner) void rpc('drafts.hold', session, m).catch(failed);
      else if (loading) loading.push(m);
      else putBack([m]);
    },

    /** The main process dropped a message of the session on screen: from there when this window has no copy of it */
    async dropped(session: string, id: string, copy?: QueuedMessage): Promise<void> {
      const m = copy ?? (await rpc('drafts.get', session).catch(() => null))?.unsent.find((x) => x.id === id);
      if (m) this.giveBack(session, m);
    },

    /** A message is under way and takes a while (`null`: it was sent): kept in case the app goes first */
    hold(session: string, id: string, m: QueuedMessage | null): void {
      if (m) underway.add(id);
      else if (!underway.delete(id)) return;
      if (m) void rpc('drafts.hold', session, m).catch(failed);
      else void rpc('drafts.release', session, id).catch(failed);
    },
  };
}
