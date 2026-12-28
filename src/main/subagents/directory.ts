// Who the sessions are to each other: finding one by what the user calls it, its relatives, whom it may message, its
// name, and what the session tools say about it. It reads the store and the runtime and starts nothing; only rename
// changes a session.

import os from 'node:os';
import path from 'node:path';
import type { RelatedSessions } from '../../shared/subagents';
import type { SessionMeta } from '../../shared/types';
import type { App } from '../app';
import { projectFolder } from '../platform';
import { clip, toMeta, type Session } from '../sessions';
import { TIERS, ago, matchTier, nameDistance, normName, unquote, type Tier } from './names';

export type Relation = 'parent' | 'sub-session' | 'fork' | 'forked from' | 'this session' | 'other';

/** A refusal the caller (tool, command, RPC) shows as it is. */
export class SubagentError extends Error {}

/** How a session may message or read another: freely (kin), after the user's approval, or not at all. */
export type AccessRule = { kind: 'free' } | { kind: 'ask' } | { kind: 'refuse'; message: string };

interface FindOptions {
  /** Who asks: a session related to it wins a tie */
  from?: string;
  /** Search only these (default: every session not in the trash) */
  among?: Session[];
  /** What to call that set when nothing matches */
  what?: string;
  /** The model of `from` asks, not the user: a session it may not list gives way to one it may, and no error names it */
  byModel?: boolean;
}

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
   * listing them.
   */
  find(ref: string, opts: FindOptions = {}): { session: Session; tier: Tier } {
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
    const { from } = opts;
    const shown = (s: Session) => !opts.byModel || !from || this.mayList(from, s);
    for (const tier of TIERS) {
      const all = tiers.get(tier);
      if (!all?.length) continue;
      // The only one is meant, wherever it is; of several, those the caller may list
      const hits = all.length === 1 ? all : all.filter(shown);
      if (!hits.length) throw new SubagentError(`"${key}" fits ${all.length} sessions of other project folders. Ask the user for the id of the one meant (/sessions ${key} shows them).`);
      if (hits.length === 1) return { session: hits[0], tier };
      const top = Math.max(...hits.map((s) => this.kinRank(opts.from, s)));
      const best = hits.filter((s) => this.kinRank(opts.from, s) === top);
      if (best.length === 1) return { session: best[0], tier };
      const sorted = [...hits].sort((a, b) => this.kinRank(opts.from, b) - this.kinRank(opts.from, a) || b.updatedAt - a.updatedAt);
      throw new SubagentError(`"${key}" fits ${hits.length} sessions; name one by its id:\n${sorted.map((s) => `  ${this.brief(s, opts.from)}`).join('\n')}`);
    }
    const near = pool
      .filter((s) => s.id !== opts.from && shown(s))
      .map((s) => ({ s, d: nameDistance(key, s.title) }))
      .sort((a, b) => a.d - b.d || b.s.updatedAt - a.s.updatedAt)
      .slice(0, 3);
    const what = opts.what ?? 'session';
    throw new SubagentError(`No ${what} matches "${key}".${near.length ? ` Closest names:\n${near.map(({ s }) => `  ${this.brief(s, opts.from)}`).join('\n')}` : ''}`);
  }

  /** The session `ref` names (see find). */
  resolve(ref: string, opts: FindOptions = {}): Session {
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
    this.app.push('sessions:changed', this.app.runtime.list(true));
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

  // ---------- Who may message, list and read whom ----------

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
  messageRule(fromId: string, to: Session): AccessRule {
    if (this.closeKin(fromId, to)) return { kind: 'free' };
    if (this.unattended(fromId)) {
      return {
        kind: 'refuse',
        message: `Not permitted: this session runs unattended (a scheduled task or a dream started it), so it may message only its parent and its own sub-sessions, and "${to.title}" is neither. Put what you wanted to say in your reply instead.`,
      };
    }
    return { kind: 'ask' };
  }

  /**
   * `to` belongs to the family of `fromId`: itself, its parent, its sub-sessions and the other ones of its parent, and
   * what it was forked from or into (they hold the same conversation).
   */
  family(fromId: string, to: Session): boolean {
    if (this.relation(fromId, to) !== 'other') return true;
    const from = this.app.store.get(fromId);
    return from?.origin === 'spawn' && !!from.parentId && this.isChild(from.parentId, to);
  }

  /** What session_list shows `fromId`: its family, and the sessions that work in the same project folder. */
  mayList(fromId: string, to: Session): boolean {
    return this.family(fromId, to) || projectFolder(this.cwdOf(fromId)) === projectFolder(this.cwdOf(to));
  }

  /**
   * Whether session_read by `fromId` needs the user: free in its family, a card for any other session, which holds what
   * the user said and did elsewhere, and refused where nobody would see the card.
   */
  readRule(fromId: string, to: Session): AccessRule {
    if (this.family(fromId, to)) return { kind: 'free' };
    if (this.unattended(fromId)) {
      return {
        kind: 'refuse',
        message: `Not permitted: this session runs unattended (a scheduled task or a dream started it), so nobody is there to allow reading "${to.title}", which is not of its family (parent, sub-sessions, forks). Say in your reply what you wanted from it.`,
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

  /** session_list's last line: what it leaves out, and how to get at it */
  private elsewhereLine(me: Session): string {
    const how = this.unattended(me.id) ? '' : '; session_read and session_send take one by its name or id, and the user is asked first';
    return `Sessions of other project folders are not listed${how}.`;
  }

  /**
   * The sessions `query` matches, best first: out of all of them for the user (/sessions <query>), out of those it may
   * list for a model (session_list with a query).
   */
  searchText(id: string, query: string, opts: { byModel?: boolean; max?: number } = {}): string {
    const { byModel = false, max = 15 } = opts;
    const me = this.session(id);
    const key = unquote(query);
    const shown = (s: Session) => !byModel || this.mayList(me.id, s);
    const tail = byModel ? [this.elsewhereLine(me)] : [];
    // This session is the header line, not a hit (its own first message often holds the name it is asked about)
    const hits = this.matches(key, me.id).filter((s) => s.id !== me.id && shown(s));
    const out: string[] = [`This session: ${me.id} "${me.title}"`, this.messagingLine(me)];
    if (!hits.length) {
      // Nothing at any tier: find() words the refusal with the closest names (or finds an empty session by its id)
      try {
        const { session } = this.find(key, { from: me.id, byModel });
        if (!shown(session)) throw new SubagentError(`No session matches "${key}" in this project folder.`);
        hits.push(session);
      } catch (err) {
        if (!(err instanceof SubagentError)) throw err;
        return [...out, err.message, ...tail].join('\n');
      }
    }
    out.push(`Sessions matching "${key}" (${hits.length}${hits.length > max ? `, the best ${max}` : ''}), best first:`);
    for (const s of hits.slice(0, max)) out.push(`  ${this.line(me.id, s)}`);
    return [...out, ...tail].join('\n');
  }

  /** The related sessions, then up to `others` recent other ones of the project folder (session_list). */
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
    const unrelated = this.all().filter((s) => !seen.has(s.id) && this.mayList(me.id, s));
    const rest = unrelated.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, others);
    const out: string[] = [`This session: ${me.id} "${me.title}"`, this.messagingLine(me)];
    out.push(rel.length ? `Related (${rel.length}):` : 'Related: none.');
    for (const { s, r } of rel) out.push(`  ${this.line(me.id, s, r)}`);
    if (rest.length) {
      out.push(`Other recent sessions (${rest.length}):`);
      for (const s of rest) out.push(`  ${this.line(me.id, s, 'other')}`);
    }
    if (unrelated.length > rest.length) out.push(`${unrelated.length - rest.length} older not shown; session_list with a query searches them by name.`);
    out.push(this.elsewhereLine(me));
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
