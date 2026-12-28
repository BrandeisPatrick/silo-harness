// A pull request's card data from the GitHub CLI: `gh pr view <url> --json …`, mapped to PullRequestInfo. The URL
// check, the field list and the mapping are pure (test/chat-cards.js runs them headless); PullRequestLookup runs gh
// through an exec function it is given, keeps each answer for a minute and runs at most a few gh calls at once.
// No Electron here.

import type { PullRequestChecks, PullRequestInfo, PullRequestRef, PullRequestState } from '../../../shared/chat-cards';
import { isRecord } from '../../platform';

/** A GitHub pull request URL: owner (letters, digits, hyphens), repository (also . and _), number. */
const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/pull\/(\d{1,9})(?:[/?#][^\s]*)?$/i;

/** The pull request a URL names, with its canonical URL, or null for anything else. */
export function parsePullRequestUrl(url: unknown): PullRequestRef | null {
  const m = PR_URL.exec(String(url ?? '').trim());
  if (!m) return null;
  const [, owner, repo, num] = m;
  if (repo === '.' || repo === '..' || /\.git$/i.test(repo)) return null;
  const number = Number(num);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  return { owner, repo, number, url: `https://github.com/${owner}/${repo}/pull/${number}` };
}

/** The fields the card asks gh for. */
export const GH_FIELDS = [
  'number',
  'title',
  'state',
  'isDraft',
  'author',
  'createdAt',
  'mergedAt',
  'closedAt',
  'additions',
  'deletions',
  'changedFiles',
  'statusCheckRollup',
  'reviewDecision',
  'mergeable',
  'headRefOid',
  'isCrossRepository',
] as const;

/** The arguments of the gh call for a pull request. */
export function ghArgs(ref: PullRequestRef): string[] {
  return ['pr', 'view', ref.url, '--json', GH_FIELDS.join(',')];
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined);
const time = (v: unknown): number | undefined => {
  if (typeof v !== 'string' || !v) return undefined;
  const t = Date.parse(v);
  // gh prints "0001-01-01T00:00:00Z" for a date that is not set
  return Number.isFinite(t) && t > 0 ? t : undefined;
};

const PASSED = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);

/** Failures a change to the branch may mend; the others were cancelled, are out of date or wait for someone */
const BROKEN = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE']);

/** One check of a statusCheckRollup: a check run (GitHub Actions or another app's) or a commit status. */
export interface Check {
  /** "test (22)", or a commit status's context */
  name: string;
  /** The GitHub Actions workflow it is part of */
  workflow?: string;
  state: 'passed' | 'failed' | 'pending';
  /** GitHub's word for how it ended ("FAILURE", "TIMED_OUT") */
  outcome: string;
  /** Failed in a way a change may mend */
  broken: boolean;
  /** Its page */
  link?: string;
  /** A commit status, which has no log of its own */
  status: boolean;
}

/** The workflow run in a check's link: the attempts of a run share it, and differ in their job */
const runOf = (link: string): string => /\/actions\/runs\/(\d+)/.exec(link)?.[1] ?? '';

/**
 * The checks of a statusCheckRollup, each once: a check that ran again (the same name in the same run, begun after the
 * first had ended) counts as it ended last.
 */
export function checkList(rollup: unknown): Check[] {
  if (!Array.isArray(rollup)) return [];
  const all: { check: Check; key: string; began?: number; ended?: number }[] = [];
  for (const c of rollup) {
    if (!isRecord(c)) continue;
    // A check run has status and conclusion; a commit status has state
    const outcome = String(c.conclusion ?? c.state ?? '').toUpperCase();
    const running = c.status !== undefined && String(c.status ?? '').toUpperCase() !== 'COMPLETED';
    // PENDING, EXPECTED, or a run that finished without a verdict yet: pending
    const state = running ? 'pending' : PASSED.has(outcome) ? 'passed' : FAILED.has(outcome) ? 'failed' : 'pending';
    const status = c.context !== undefined;
    const name = String((status ? c.context : c.name) ?? '');
    const link = String((status ? c.targetUrl : c.detailsUrl) ?? '');
    const workflow = typeof c.workflowName === 'string' ? c.workflowName : '';
    const check: Check = { name, state, outcome: running ? '' : outcome, broken: state === 'failed' && BROKEN.has(outcome), status };
    if (workflow) check.workflow = workflow;
    if (link) check.link = link;
    all.push({ check, key: JSON.stringify([status, name, workflow, runOf(link)]), began: time(c.startedAt), ended: time(c.completedAt) });
  }
  const replaced = (a: (typeof all)[number]) => a.ended !== undefined && all.some((b) => b !== a && b.key === a.key && b.check.name && b.began !== undefined && b.began >= a.ended! && b.began > (a.began ?? 0));
  return all.filter((a) => !replaced(a)).map((a) => a.check);
}

/** The checks of a statusCheckRollup (check runs and commit statuses), summed up; null when there are none. */
export function checksOf(rollup: unknown): PullRequestChecks | null {
  const list = checkList(rollup);
  if (!list.length) return null;
  const count = (state: Check['state']) => list.filter((c) => c.state === state).length;
  const [passed, failed, pending] = [count('passed'), count('failed'), count('pending')];
  return { state: failed ? 'failing' : pending ? 'pending' : 'passing', total: list.length, passed, failed, pending, broken: list.filter((c) => c.broken).length };
}

/** Maps gh's JSON for a pull request to the card's data. */
export function pullRequestFromGh(json: unknown, ref: PullRequestRef, now: number): PullRequestInfo {
  if (!isRecord(json)) return { ref, found: false, error: 'gh gave no pull request', fetchedAt: now };
  const raw = String(json.state ?? '').toUpperCase();
  const state: PullRequestState = raw === 'MERGED' ? 'merged' : raw === 'CLOSED' ? 'closed' : json.isDraft === true ? 'draft' : 'open';
  const at = state === 'merged' ? time(json.mergedAt) ?? time(json.closedAt) : state === 'closed' ? time(json.closedAt) : time(json.createdAt);
  const author = isRecord(json.author) && typeof json.author.login === 'string' ? json.author.login : undefined;
  const decision = String(json.reviewDecision ?? '').toUpperCase();
  const review = decision === 'APPROVED' ? 'approved' : decision === 'CHANGES_REQUESTED' ? 'changes' : decision === 'REVIEW_REQUIRED' ? 'required' : null;
  const info: PullRequestInfo = {
    ref,
    found: true,
    title: typeof json.title === 'string' ? json.title.replace(/\s+/g, ' ').trim() : undefined,
    state,
    author,
    at,
    files: num(json.changedFiles),
    additions: num(json.additions),
    deletions: num(json.deletions),
    checks: checksOf(json.statusCheckRollup),
    head: typeof json.headRefOid === 'string' && json.headRefOid ? json.headRefOid : undefined,
    fork: json.isCrossRepository === true || undefined,
    review,
    conflicts: String(json.mergeable ?? '').toUpperCase() === 'CONFLICTING' && (state === 'open' || state === 'draft'),
    fetchedAt: now,
  };
  for (const k of Object.keys(info) as (keyof PullRequestInfo)[]) if (info[k] === undefined) delete info[k];
  return info;
}

/** What a failed gh call says, in a few words. */
export function ghError(err: unknown): string {
  const e = (isRecord(err) ? err : {}) as { code?: unknown; killed?: boolean; signal?: unknown; stderr?: unknown; message?: unknown };
  if (e.code === 'ENOENT') return 'gh is not installed';
  if (e.killed || e.signal === 'SIGTERM') return 'gh took too long';
  const text = `${String(e.stderr ?? '')}\n${String(e.message ?? '')}`;
  if (/gh auth login|not logged in|authentication|GH_TOKEN/i.test(text)) return 'gh is not signed in';
  if (/could not resolve to a pullrequest|not found|404/i.test(text)) return 'Pull request not found';
  if (/could not resolve host|network|timed? ?out|ECONNRESET|ENOTFOUND/i.test(text)) return 'GitHub could not be reached';
  const line = String(e.stderr ?? '').split('\n').map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 160) : 'gh failed';
}

/** Runs gh with these arguments; resolves to its stdout, rejects like child_process.execFile. `log`: a long answer. `cwd`: in this repository. */
export type GhExec = (args: string[], opts?: { log?: boolean; cwd?: string }) => Promise<string>;

export interface LookupOptions {
  exec: GhExec;
  now?: () => number;
  /** How long an answer is kept (default a minute) */
  ttlMs?: number;
  /** gh calls at once (default 3) */
  concurrency?: number;
}

/** gh lookups with a cache: one call per pull request at a time, an answer kept for a minute, a few calls at once. */
export class PullRequestLookup {
  private readonly cache = new Map<string, PullRequestInfo>();
  private readonly inflight = new Map<string, Promise<PullRequestInfo>>();
  private readonly queue: (() => void)[] = [];
  private running = 0;
  private readonly now: () => number;
  private readonly ttl: number;
  private readonly concurrency: number;

  constructor(private readonly opts: LookupOptions) {
    this.now = opts.now ?? Date.now;
    this.ttl = opts.ttlMs ?? 60_000;
    this.concurrency = Math.max(1, opts.concurrency ?? 3);
  }

  /** The card data for a pull request URL (`fresh`: asked now, whatever is kept); throws for a URL that is not one. */
  get(url: string, opts: { fresh?: boolean } = {}): Promise<PullRequestInfo> {
    const ref = parsePullRequestUrl(url);
    if (!ref) return Promise.reject(new Error('Not a GitHub pull request URL'));
    const kept = this.cache.get(ref.url);
    if (kept && !opts.fresh && this.now() - kept.fetchedAt < this.ttl) return Promise.resolve(kept);
    const going = this.inflight.get(ref.url);
    if (going) return going;
    const p = this.slot(() => this.fetch(ref)).finally(() => this.inflight.delete(ref.url));
    this.inflight.set(ref.url, p);
    return p;
  }

  /** Forgets every kept answer (tests). */
  clear(): void {
    this.cache.clear();
  }

  private async fetch(ref: PullRequestRef): Promise<PullRequestInfo> {
    let info: PullRequestInfo;
    try {
      const out = await this.opts.exec(ghArgs(ref));
      let json: unknown;
      try {
        json = JSON.parse(out);
      } catch {
        json = null;
      }
      info = pullRequestFromGh(json, ref, this.now());
    } catch (err) {
      info = { ref, found: false, error: ghError(err), fetchedAt: this.now() };
    }
    this.cache.set(ref.url, info);
    return info;
  }

  private slot<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.running++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            this.running--;
            this.queue.shift()?.();
          });
      };
      if (this.running < this.concurrency) start();
      else this.queue.push(start);
    });
  }
}
