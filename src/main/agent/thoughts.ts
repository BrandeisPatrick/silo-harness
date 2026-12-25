// A reply as the window showed it while it came in. The model's thinking is kept with the reply it led to, so that the
// session still shows it when it is opened again. It is the app's: no model is sent it (providers/complete.ts drops it;
// Anthropic's own blocks, which do go back, are kept apart under THINKING_KEY). The text is kept when a Stop cuts the
// reply, as far as it had come.

import type { AgentEvent } from '../../shared/types';
import type { Reply } from '../providers';
import { type Msg, THINKING_KEY, THOUGHT, WRITTEN_AT } from '../sessions';

/** The most of one reply's thinking that is kept: its start */
const MAX_THOUGHT = 40_000;

export class Thoughts {
  private text = '';
  /** The reply's own text so far */
  private said = '';
  private since = 0;
  /** When something else came after the thinking: how long it took is up to there */
  private until = 0;

  constructor(private readonly now: () => number) {}

  /** A model call starts, or its reply was taken back */
  reset(): void {
    this.text = this.said = '';
    this.since = this.until = 0;
  }

  observe(ev: AgentEvent): void {
    if (ev.type === 'text_delta') this.said += ev.text;
    if (ev.type === 'reply_discarded') this.reset();
    else if (ev.type === 'thinking_delta') {
      if (!this.text) this.since = this.now();
      this.text += ev.text;
      this.until = 0;
    } else if (this.text && !this.until && (ev.type === 'text_delta' || ev.type === 'input_progress')) this.until = this.now();
  }

  /** The reply's message, with what is kept beside it: when it was written, its thinking. */
  mark(msg: Msg, reply: Pick<Reply, 'thinking'>): Msg {
    const m = msg as unknown as Record<string, unknown>;
    if (typeof msg.content === 'string' && msg.content.trim()) m[WRITTEN_AT] = this.now();
    // The native Anthropic path's thinking goes back with the reply, on that path only (providers/anthropic.ts)
    if (reply.thinking?.length) m[THINKING_KEY] = reply.thinking;
    if (this.text.trim()) {
      const ms = Math.max(0, (this.until || this.now()) - this.since);
      m[THOUGHT] = { text: this.text.length > MAX_THOUGHT ? `${this.text.slice(0, MAX_THOUGHT)}…` : this.text, ms };
    }
    this.reset();
    return msg;
  }

  /** The reply a Stop cut, as far as the user saw it (a call still being written is not in it); null without any text. */
  cut(): Msg | null {
    return this.said.trim() ? this.mark({ role: 'assistant', content: this.said }, {}) : null;
  }
}
