// What the user typed for a session and no model has got yet (src/main/sessions/drafts.ts). Types only.

import type { ImageAttachment, QueuedMessage } from './session';

/** What the chat bar holds for a session */
export interface Draft {
  text: string;
  images: ImageAttachment[];
}

export interface DraftsRpc {
  /** The session's draft, and the messages sent there that did not reach the agent (oldest first) */
  'drafts.get': (session: string) => Draft & { unsent: QueuedMessage[] };
  /** The chat bar holds this now. `images` unset: the same as before. `taken`: unsent messages that are in this draft now */
  'drafts.save': (session: string, draft: { text: string; images?: ImageAttachment[] }, taken?: string[]) => void;
  /** A message that did not arrive, or that is on its way and takes a while (its images are being made smaller): kept until it is taken or released */
  'drafts.hold': (session: string, message: QueuedMessage) => void;
  /** That message was sent */
  'drafts.release': (session: string, id: string) => void;
  /** The answer to drafts:save: what the chat bar holds is saved */
  'drafts.saved': () => void;
}

export interface DraftsEvents {
  /** The app quits: save what the chat bar holds now */
  'drafts:save': null;
}
