import type { AgentEvent, AppConfig } from '../../shared/types';
import { clip, displayText, type Msg, type Session, type SessionStore, toMeta } from '../sessions';
import { askFor, askText, type CallInfo, callSource, type CallSource, type Usage } from '../providers';
import { isSyntheticUser } from '../sessions';

const SYSTEM = 'You name chat sessions. Reply with only a title of at most six words. No quotes, no trailing period.';
const MAX_INPUT = 1200;
const MAX_TITLE = 60;
const TIMEOUT_MS = 60_000;

/** Opening quote → closing quote; a reply wrapped in one of these pairs is unwrapped. */
const PAIRS: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '«': '»', '「': '」', '*': '*' };
const TRAILING_PUNCT = /[\s.,;:!?…。，；：！？、\-–—]+$/;

/** The user turn of a title request (first user message plus first assistant text), or null before the first exchange. */
export function titlePrompt(session: Session): string | null {
  const msgs = session.compactions?.[0]?.folded ?? session.messages;
  const user = msgs.find((m) => m.role === 'user' && !isSyntheticUser(m));
  if (!user || !msgs.some((m) => m.role === 'assistant')) return null;
  const question = displayText(user.content).trim();
  if (!question) return null;
  const reply = msgs.find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim());
  const answer = typeof reply?.content === 'string' ? reply.content.trim() : '';
  return `${clip(question, MAX_INPUT)}\n\nAssistant reply:\n${clip(answer, MAX_INPUT)}`;
}

/** Cleans a model reply into a title: no reasoning, labels, quotes, markdown or trailing punctuation; at most 60 characters. */
export function sanitizeTitle(raw: string): string {
  let t = String(raw ?? '')
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, ' ') // reasoning, closed or cut off by the token limit
    .replace(/\*\*|`/g, '')
    .trim()
    .replace(/^[^\n:]{0,40}\btitle\s*[:：]\s*/i, ''); // "Title: …", "Here is a title: …"
  t = t.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  t = t.replace(/^(?:#{1,6}\s+|>\s*|[-*+•]\s+|\d+[.)]\s+)+/, '').replace(/\s+/g, ' ').trim();
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(TRAILING_PUNCT, '');
    const close = PAIRS[t[0]];
    if (close && t.length > 1 && t.endsWith(close)) t = t.slice(1, -1).trim();
    t = t.replace(/^["'“”‘’«»「」]+/, '').replace(/["“”«»「」]+$/, '').trim();
  }
  if (Array.from(t).length > MAX_TITLE) {
    const cut = clip(t, MAX_TITLE);
    const space = cut.lastIndexOf(' ');
    t = (space >= MAX_TITLE / 2 ? cut.slice(0, space) : cut).replace(TRAILING_PUNCT, '');
  }
  return t;
}

/** Asks the model set for titles, else the session's, for a short session title. Resolves to '' when the reply holds nothing usable. `onUsage` gets the call's tokens. */
export async function generateTitle(cfg: AppConfig, prompt: string, onUsage?: (u: Usage, on: AppConfig) => void): Promise<string> {
  const messages: Msg[] = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: prompt },
  ];
  return askFor(cfg, 'title', async (on, tries) => sanitizeTitle(await askText(on, messages, { maxTokens: 32, signal: AbortSignal.timeout(TIMEOUT_MS), onUsage: (u) => onUsage?.(u, on), tries })));
}

export interface TitleHost {
  session: Session;
  /** Sessions whose title generation has started: one attempt per session */
  readonly titleAttempts: Set<string>;
  readonly getConfig: () => AppConfig;
  readonly store: SessionStore;
  readonly emit: (ev: AgentEvent) => void;
  charge(src: CallSource | null, usage: Usage, info: CallInfo): void;
}

/**
 * Gives the session a short model-generated title after a completed run. The caller does not await it and
 * only logs failures. `session` is the run's session, which may no longer be the current one when this ends.
 */
export async function generateSessionTitle(host: TitleHost, session: Session): Promise<void> {
  const cfg = host.getConfig();
  if (!cfg.autoTitles || session.titleLocked || host.titleAttempts.has(session.id)) return;
  const prompt = titlePrompt(session);
  if (!prompt) return;
  host.titleAttempts.add(session.id);
  const sent = Date.now();
  const title = await generateTitle(cfg, prompt, (usage, on) => {
    if (session === host.session) host.charge(callSource(on), usage, { for: 'title', ms: Date.now() - sent });
  });
  // The user may have renamed or deleted the session, or turned the feature off, while the model answered.
  if (!title || title === session.title || session.titleLocked) return;
  if (host.store.get(session.id) !== session || !host.getConfig().autoTitles) return;
  session.title = title;
  session.titleLocked = true;
  host.store.save(session, false);
  host.emit({ type: 'session_changed', session: toMeta(session) });
}
