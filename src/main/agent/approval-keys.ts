import { actionKey } from '../permissions';
import type { BrowserApproval } from '../tools';
import type { BrowserFacts } from './classifier';

/** Browser cards a PreToolUse hook's "allow" does not skip: money and accounts are the user's, as in bypass mode. */
export const USER_ONLY_CARDS = new Set(['purchase', 'account']);

/** What an answer concerned, for what Auto mode learns: the site, the MCP server, the programs, a tool's own key. */
export function learnKey(name: string, programs: string[], browser?: BrowserApproval, sessionKey?: string): string {
  if (browser) return browser.site.origin;
  if (name.startsWith('mcp__')) return programs[0] ?? '';
  if (name === 'bash' || name === 'terminal_run') return programs.join(', ');
  return sessionKey ?? '';
}

/**
 * What a browser action Allow on its Auto mode block lets through once: the tool, the card, the site and the card's
 * first line. A page script also by its code: the Allow covers the script that was blocked, not another on that site.
 */
export function browserActionKey(name: string, detail: string, b: BrowserApproval): string {
  const code = b.card === 'eval' ? (b.check?.code ?? '') : '';
  return actionKey(name, [b.card, b.site.origin, detail.split('\n')[0] ?? '', code].join('\u0000'));
}

/** What Auto mode's check is told about a browser card (classifier.ts): never the page's text or the model's reason. */
export function browserFacts(detail: string, b: BrowserApproval): BrowserFacts {
  const kind = b.check?.kind === 'eval' || b.card === 'eval' ? 'page script' : b.check?.kind === 'act' || b.card === 'sensitive' ? 'act' : 'read';
  return {
    card: b.card,
    kind,
    site: b.site.display,
    siteKey: b.site.origin,
    ...(b.check?.url ? { url: b.check.url } : {}),
    ...(b.note ? { note: b.note } : {}),
    ...(b.reason ? { flag: b.reason } : {}),
    what: detail.split('\n')[0] ?? '',
    ...(b.check?.code !== undefined ? { code: b.check.code } : {}),
  };
}

/** What a call stopped while it waited gets back. */
export const INTERRUPTED = 'Tool call was interrupted before it produced a result.';

/** A shell result that ran out of time (tools/shell.ts), for a timing record's outcome. */
export const TIMED_OUT = /killed \(timeout after \d+ ms\)/;

/** A hook's block reason for a notice: without the "<Event> hook error: [<command>]: " prefix the model reads. */
export function plainReason(s: string): string {
  return s.replace(/^\S+ hook (?:error|feedback): \[[^\]]*\]: /gm, '');
}
