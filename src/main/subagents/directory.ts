// Who the sessions are to each other: finding one by what the user calls it, its relatives, whom it may message, its
// name, and what the session tools say about it. It reads the store and the runtime and starts nothing; only rename
// changes a session.

import os from 'node:os';
import path from 'node:path';
import type { RelatedSessions } from '../../shared/subagents';
import type { SessionMeta } from '../../shared/types';
import type { App } from '../app';
import { clip, toMeta, type Session } from '../sessions';
import { TIERS, ago, matchTier, nameDistance, normName, unquote, type Tier } from './names';

export type Relation = 'parent' | 'sub-session' | 'fork' | 'forked from' | 'this session' | 'other';

/** A refusal the caller (tool, command, RPC) shows as it is. */
export class SubagentError extends Error {}

/** How a session may message another: freely (close kin), after the user's approval, or not at all. */
export type MessageRule = { kind: 'free' } | { kind: 'ask' } | { kind: 'refuse'; message: string };

const one = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export class SessionDirectory {
  constructor(private readonly app: App) {}

  // ---------- Looking sessions up ----------

  /** The session with this id; a refusal when there is none. */
  session(id: string): Session {
    const s = this.app.store.get(String(id ?? ''));
    if (!s) throw new SubagentError(`No session with id "${id}".`);
    return s;
  }

  private meta(id: string): SessionMeta {
    return this.app.runtime.meta(id);
  }

  /**
   * Every session not in the trash: those with messages, and empty ones the user named already (renamed before the
   * first message, or a sub-session about to start). An empty "New session" is nothing to find.
   */
  private all(): Session[] {
    return this.app.store.all().filter((s) => s.messages.length > 0 || s.titleLocked === true);
  }

  /** How many parent links are above a session. */
  depth(id: string): number {
    let n = 0;
    let s = this.app.store.get(id);
    const seen = new Set<string>();
    while (s?.parentId && !seen.has(s.id)) {
      seen.add(s.id);
      n++;
      s = this.app.store.get(s.parentId);
    }
    return n;
  }

  children(id: string): Session[] {
    return this.all()
      .filter((s) => s.parentId === id && s.origin === 'spawn')
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  forks(id: string): Session[] {
    return this.all()
      .filter((s) => s.forkedFrom === id)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  relation(of: string, to: Session): Relation {
    const me = this.app.store.get(of);
    if (of === to.id) return 'this session';
    if (me?.parentId === to.id) return 'parent';
    if (me?.forkedFrom === to.id) return 'forked from';
    if (to.parentId === of && to.origin === 'spawn') return 'sub-session';
    if (to.forkedFrom === of) return 'fork';
    return 'other';
  }

  related(id: string): RelatedSessions {
    const s = this.session(id);
    const parent = s.parentId && this.app.store.get(s.parentId) ? this.meta(s.parentId) : null;
    return { parent, children: this.children(s.id).map((c) => this.meta(c.id)), forks: this.forks(s.id).map((f) => this.meta(f.id)) };
  }

  /** 2 for a session related to `from` (parent, sub-session, fork, source), 1 for another one, 0 for `from` itself. */
  private kinRank(from: string | undefined, s: Session): number {
    if (!from) return 1;
    if (s.id === from) return 0;
    return this.relation(from, s) === 'other' ? 1 : 2;
  }

  /**
   * The one session `ref` names, and how (names.ts): an exact id, a unique id prefix, the name written loosely, a
   * unique name prefix, a name holding every word, a close misspelling; the first tier with a hit wins. Several hits
   * in it: a session related to `from` beats an unrelated one, which beats `from` itself; still several is an error
   * listing them. `among` narrows the search (default: every session not in the trash); `what` names that set in
   * the error when nothing matches.
   */
  find(ref: string, opts: { from?: string; among?: Session[]; what?: string } = {}): { session: Session; tier: Tier } {
    const key = unquote(String(ref ?? ''));
    if (!key) throw new SubagentError('Name a session by its name or id.');
    const pool = opts.among ?? this.all();
    const byId = pool.find((s) => s.id === key) ?? (opts.among ? undefined : this.app.store.get(key));
    if (byId) return { session: byId, tier: 'id' };
    const tiers = new Map<Tier, Session[]>();
    for (const s of pool) {
      const t = matchTier(key, s);
      if (t) tiers.set(t, [...(tiers.get(t) ?? []), s]);
    }
    for (const tier of TIERS) {
      const hits = tiers.get(tier);
      if (!hits?.length) continue;
      if (hits.length === 1) return { session: hits[0], tier };
      const top = Math.max(...hits.map((s) => this.kinRank(opts.from, s)));
      const best = hits.filter((s) => this.kinRank(opts.from, s) === top);
      if (best.length === 1) return { session: best[0], tier };
      const sorted = [...hits].sort((a, b) => this.kinRank(opts.from, b) - this.kinRank(opts.from, a) || b.updatedAt - a.updatedAt);
      throw new SubagentError(`"${key}" fits ${hits.length} sessions; name one by its id:\n${sorted.map((s) => `  ${this.brief(s, opts.from)}`).join('\n')}`);
    }
    const near = pool
      .filter((s) => s.id !== opts.from)
      .map((s) => ({ s, d: nameDistance(key, s.title) }))
      .sort((a, b) => a.d - b.d || b.s.updatedAt - a.s.updatedAt)
      .slice(0, 3);
    const what = opts.what ?? 'session';
    throw new SubagentError(`No ${what} matches "${key}".${near.length ? ` Closest names:\n${near.map(({ s }) => `  ${this.brief(s, opts.from)}`).join('\n')}` : ''}`);
  }

  /** The session `ref` names (see find). */
  resolve(ref: string, opts: { from?: string; among?: Session[]; what?: string } = {}): Session {
    return this.find(ref, opts).session;
  }

  /** Every session `query` matches at any tier (not only uniquely), best first: tier, then related, then recent. */
  matches(query: string, from?: string): Session[] {
    const key = unquote(String(query ?? ''));
    if (!key) return [];
    return this.all()
      .map((s) => ({ s, t: matchTier(key, s) }))
      .filter((x): x is { s: Session; t: Tier } => x.t !== null)
      .sort((a, b) => TIERS.indexOf(a.t) - TIERS.indexOf(b.t) || this.kinRank(from, b.s) - this.kinRank(from, a.s) || b.s.updatedAt - a.s.updatedAt)
      .map((x) => x.s);
  }

  /** Other sessions with the same name as `id`, written loosely: a lookup by that name is then ambiguous. */
  namesakes(id: string): Session[] {
    const me = this.session(id);
    const name = normName(me.title);
    return this.all().filter((s) => s.id !== me.id && normName(s.title) === name);
  }

  /**
   * Renames a session the way the sidebar does (the title is locked against generated titles) and tells the window.
   * Returns the other sessions that already had that name.
   */
  rename(id: string, title: string): { session: Session; namesakes: Session[] } {
    const clean = unquote(title);
    if (!clean) throw new SubagentError('A session name cannot be empty.');
    this.session(id);
    const s = this.app.store.rename(id, clean);
    this.app.runtime.emit(s.id, { type: 'session_changed', session: toMeta(s) });
    this.listChanged();
    return { session: s, namesakes: this.namesakes(s.id) };
  }

  /** "…: 1 other session is also called "x" (id 4cd9…): …" for a rename's answer, or '' */
  namesakeWarning(namesakes: Session[]): string {
    if (!namesakes.length) return '';
    const ids = namesakes.map((s) => s.id).join(', ');
    return `${one(namesakes.length, 'other session')} ${namesakes.length === 1 ? 'is' : 'are'} also called that (${ids}), so a lookup by this name is ambiguous: use the id, or pick a name of its own.`;
  }

  /** The window's session list (a name or a merge mark changed). */
  listChanged(): void {
    this.app.push('sessions:changed', this.app.runtime.list());
  }

  /** The folder a session works in */
  cwdOf(s: Session | string): string {
    return (typeof s === 'string' ? this.session(s) : s).cwd ?? this.app.config().workingDirectory;
  }

  /** …with the home folder as ~ */
  folder(s: Session): string {
    const dir = this.cwdOf(s);
    const home = os.homedir();
    return dir === home ? '~' : dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;
  }

  /** id, name, folder and last activity: enough to tell two sessions apart */
  private brief(s: Session, from?: string): string {
    const rel = from ? this.relation(from, s) : 'other';
    return `${s.id}  "${s.title}"${rel === 'other' ? '' : `  ${rel}`}  ${this.folder(s)}  active ${ago(s.updatedAt)}`;
  }

  /** running, waiting for the user, merged, or idle */
  state(id: string): string {
    const st = this.app.runtime.status(id);
    if (st.attention === 'approval') return 'waiting for the user (approval)';
    if (st.attention === 'plan') return 'waiting for the user (plan)';
    if (st.running) return 'running';
    if (this.app.store.get(id)?.mergedInto) return 'merged';
    return 'idle';
  }

  /** First line of the session's last assistant text, or '' */
  lastReplyLine(s: Session, max = 120): string {
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const m = s.messages[i];
      if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
        const line = m.content.trim().split('\n').find((l) => l.trim()) ?? '';
        return clip(line.trim(), max) + (line.trim().length > max ? '…' : '');
      }
    }
    return '';
  }

  // ---------- Who may message whom ----------

  /** True when `from` may write to `to` without an approval: its parent or one of its own sub-sessions. */
  closeKin(fromId: string, to: Session): boolean {
    const from = this.app.store.get(fromId);
    return !!from && (from.parentId === to.id || this.isChild(fromId, to));
  }

  /** `to` is a sub-session `fromId` started */
  isChild(fromId: string, to: Session): boolean {
    return to.parentId === fromId && to.origin === 'spawn';
  }

  /**
   * True for a session a scheduled task or a dream started, or one below such a session in the parent chain: nobody
   * is watching it to answer an approval card.
   */
  unattended(id: string): boolean {
    const seen = new Set<string>();
    for (let s = this.app.store.get(id); s && !seen.has(s.id); s = s.parentId ? this.app.store.get(s.parentId) : undefined) {
      if (s.origin === 'schedule' || s.origin === 'dream') return true;
      seen.add(s.id);
    }
    return false;
  }

  /**
   * Whether session_send from `fromId` to `to` needs the user: free to its parent and its own sub-sessions, an
   * approval card for any other session, and refused outright from an unattended session (no one would see the card).
   */
  messageRule(fromId: string, to: Session): MessageRule {
    if (this.closeKin(fromId, to)) return { kind: 'free' };
    if (this.unattended(fromId)) {
      return {
        kind: 'refuse',
        message: `Not permitted: this session runs unattended (a scheduled task or a dream started it), so it may message only its parent and its own sub-sessions, and "${to.title}" is neither. Put what you wanted to say in your reply instead.`,
      };
    }
    return { kind: 'ask' };
  }

  /** session_list's line on whom this session can message without the user's approval */
  messagingLine(me: Session): string {
    if (this.unattended(me.id)) return 'Messages (session_send): this session runs unattended, so it can message only its parent and its own sub-sessions; a message to any other session is refused.';
    return 'Messages (session_send): your parent and your own sub-sessions take them without approval; a message to any other session asks the user first.';
  }

  // ---------- Text views (session_list, /sessions, session_read) ----------

  /** id, name, relation, state, folder, last activity and the first line of the last reply */
  line(of: string, s: Session, relation = this.relation(of, s)): string {
    const last = this.lastReplyLine(s);
    return `${s.id}  "${s.title}"  ${relation}  ${this.state(s.id)}  ${this.folder(s)}  active ${ago(s.updatedAt)}${last ? `  last: ${last}` : ''}`;
  }

  /** The sessions `query` matches, out of all of them, best first (session_list with a query, /sessions <query>). */
  searchText(id: string, query: string, max = 15): string {
    const me = this.session(id);
    const key = unquote(query);
    // This session is the header line, not a hit (its own first message often holds the name it is asked about)
    const hits = this.matches(key, me.id).filter((s) => s.id !== me.id);
    const out: string[] = [`This session: ${me.id} "${me.title}"`, this.messagingLine(me)];
    if (!hits.length) {
      // Nothing at any tier: find() words the refusal with the closest names (or finds an empty session by its id)
      try {
        hits.push(this.find(key, { from: me.id }).session);
      } catch (err) {
        if (!(err instanceof SubagentError)) throw err;
        out.push(err.message);
        return out.join('\n');
      }
    }
    out.push(`Sessions matching "${key}" (${hits.length}${hits.length > max ? `, the best ${max}` : ''}), best first:`);
    for (const s of hits.slice(0, max)) out.push(`  ${this.line(me.id, s)}`);
    return out.join('\n');
  }

  /** The related sessions, then up to `others` recent other ones. */
  listText(id: string, others = 10): string {
    const me = this.session(id);
    const rel: { s: Session; r: Relation }[] = [];
    const seen = new Set<string>([me.id]);
    const add = (s: Session | undefined, r: Relation) => {
      if (s && !seen.has(s.id)) {
        seen.add(s.id);
        rel.push({ s, r });
      }
    };
    if (me.parentId) add(this.app.store.get(me.parentId), 'parent');
    if (me.forkedFrom) add(this.app.store.get(me.forkedFrom), 'forked from');
    for (const c of this.children(me.id)) add(c, 'sub-session');
    for (const f of this.forks(me.id)) add(f, 'fork');
    const unrelated = this.all().filter((s) => !seen.has(s.id));
    const rest = unrelated.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, others);
    const out: string[] = [`This session: ${me.id} "${me.title}"`, this.messagingLine(me)];
    out.push(rel.length ? `Related (${rel.length}):` : 'Related: none.');
    for (const { s, r } of rel) out.push(`  ${this.line(me.id, s, r)}`);
    if (rest.length) {
      out.push(`Other recent sessions (${rest.length}):`);
      for (const s of rest) out.push(`  ${this.line(me.id, s, 'other')}`);
    }
    if (unrelated.length > rest.length) out.push(`${unrelated.length - rest.length} older not shown; session_list with a query searches every session by name.`);
    return out.join('\n');
  }

  /** The last `last` messages of a session as text. */
  readText(id: string, last = 6): string {
    const s = this.session(id);
    const n = Math.max(1, Math.min(30, Math.floor(Number(last) || 6)));
    const msgs = s.messages.slice(-n);
    const names = new Map<string, string>();
    for (const m of s.messages) if (m.role === 'assistant') for (const tc of m.tool_calls ?? []) if (tc.type === 'function') names.set(tc.id, tc.function.name);
    const text = (c: unknown) =>
      typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c.map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text: string }).text) : '[image]')).join('\n')
          : '';
    const cut = (t: string, max: number) => (t.length <= max ? t : `${t.slice(0, max)} …[${t.length - max} more characters]`);
    const lines = msgs.map((m) => {
      if (m.role === 'user') return `USER: ${cut(text(m.content).trim(), 4000)}`;
      if (m.role === 'assistant') {
        const parts = [];
        const t = text(m.content).trim();
        if (t) parts.push(`ASSISTANT: ${cut(t, 4000)}`);
        for (const tc of m.tool_calls ?? []) if (tc.type === 'function') parts.push(`ASSISTANT CALLS ${tc.function.name}(${cut(tc.function.arguments, 300)})`);
        return parts.join('\n') || 'ASSISTANT: (empty)';
      }
      if (m.role === 'tool') return `RESULT OF ${names.get(m.tool_call_id) ?? 'tool'}: ${cut(text(m.content).trim(), 500)}`;
      return '';
    });
    const head = `Session ${s.id} "${s.title}" (${this.state(s.id)}): the last ${one(msgs.length, 'message')} of ${s.messages.length}.`;
    return [head, '', ...lines.filter(Boolean)].join('\n\n').replace(/\n\n\n/, '\n');
  }
}
