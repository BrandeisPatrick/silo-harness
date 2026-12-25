// The audit log for a person (`silo audit`): a line of plain words each, or rows for a spreadsheet.

import type { AuditLine } from '../../shared/records';
import { auditDir, type Broken, readLog } from './audit-file';
import { csvRow } from './csv';
import { localDay } from './when';

export interface AuditQuery {
  from?: Date;
  to?: Date;
  /** A session's id, or how it starts */
  session?: string;
}

/** The lines asked for, oldest first. All of the log is read: whether it is whole can only be told by all of it. */
export function auditLines(dataDir: string, q: AuditQuery): { lines: AuditLine[]; broken: Broken[] } {
  const lines: AuditLine[] = [];
  const broken = readLog(auditDir(dataDir), (l) => {
    const line = l as unknown as AuditLine;
    const at = Date.parse(line.time);
    if ((q.from && at < q.from.getTime()) || (q.to && at > q.to.getTime())) return;
    if (q.session && !line.session?.startsWith(q.session) && !line.parent?.startsWith(q.session)) return;
    lines.push(line);
  });
  return { lines, broken };
}

const PLACE = { window: 'in the window', phone: 'on the phone', editor: 'in the editor' };
const HOLDS = { once: '', session: 'for the session', project: 'for the project', skill: 'for the skill' };
const BY: Record<string, string> = { mode: 'by the mode', sandbox: 'to run in the sandbox', 'earlier answer': 'by an earlier answer', check: "by Auto mode's check", flow: 'by the flow', settings: 'by the settings', nobody: 'since nobody was there to ask', stop: 'since it was stopped' };

/** An organisation's ask rule, as a line has it (agent/tool-run.ts) */
const THEIR_ASK = 'permissions.ask: ';

function decided(l: AuditLine): string {
  if (!l.by) return l.decision ?? '';
  const by =
    l.by === 'rule' ? `by the rule ${l.rule}`
    : l.by === 'hook' ? `by the hook ${l.hook ?? ''}`.trimEnd()
    : l.by === 'organisation' ? `by your organisation (${l.rule ?? `the hook ${l.hook ?? ''}`.trimEnd()})`
    : l.by === 'person' ? ['by a person', l.from && PLACE[l.from], l.scope && HOLDS[l.scope], l.rule && (l.rule.startsWith(THEIR_ASK) ? `(asked by your organisation: ${l.rule})` : `(asked by the rule ${l.rule})`), l.hook && `(asked by the hook ${l.hook})`].filter(Boolean).join(' ')
    : `${BY[l.by] ?? `by ${l.by}`}${l.by === 'mode' && l.mode ? ` (${l.mode})` : ''}`;
  return `${l.decision} ${by}${l.decision === 'allowed' && l.ok === false ? ', and it failed' : ''}`;
}

const counted = (count: Record<string, number> | undefined): string => {
  const words: Record<string, string> = { modelCalls: 'model calls', toolCalls: 'tool calls', blocked: 'refused', trash: 'from the trash', days: 'days of this log' };
  return Object.entries(count ?? {}).flatMap(([k, n]) => (n ? [k === 'usd' ? `$${n.toFixed(n < 0.01 ? 4 : 2)}` : `${n} ${words[k] ?? k}`] : [])).join(', ');
};
const changed = (l: AuditLine): string => (l.was !== undefined || l.value !== undefined ? (l.change === 'changed' ? `${l.was ?? 'not set'} → ${l.value ?? 'not set'}` : `${l.change} ${l.value ?? l.was}`) : (l.change ?? ''));

/** What happened, and what is to be said of it */
function said(l: AuditLine): [string, string] {
  const target = l.target ?? '';
  switch (l.event) {
    case 'run.start':
      return [l.parent ? 'sub-session started' : 'run started', [l.folder, l.mode && `${l.mode} mode`, l.model && `${l.model}${l.provider ? ` at ${l.provider}` : ''}`].filter(Boolean).join(', ')];
    case 'run.end':
      return ['run ended', [l.reason, counted(l.count), l.ms !== undefined && `${(l.ms / 1000).toFixed(1)} s`].filter(Boolean).join(', ')];
    case 'tool':
      return [`${l.tool}${target ? ` ${target}` : ''}`, decided(l)];
    case 'retention':
      return ['removed as too old', counted(l.count)];
    case 'mode':
      return ['mode', `now ${l.value}`];
    case 'rule':
      return [`${target} rule ${l.change}`, [l.rule, l.folder && `in ${l.folder}`].filter(Boolean).join(' ')];
    case 'trust':
      return [`trust ${l.change}`, [target, l.folder && `in ${l.folder}`].filter(Boolean).join(' ')];
    case 'key':
      return [`key ${l.change}`, target];
    case 'setting':
      return [`setting ${target}`, changed(l)];
    case 'mcp':
      return [`MCP server ${target}`, l.change ?? ''];
    case 'plugin':
      return [`plugin ${target}`, changed(l)];
    case 'remote':
      return [`phone access`, [l.change, target].filter(Boolean).join(' ')];
    case 'flow.sign':
      return [`flow ${target}`, `${l.change} by a person`];
    case 'session.delete':
      return ['session', l.change ?? 'deleted'];
    default:
      return [l.event, [l.change, counted(l.count)].filter(Boolean).join(', ')];
  }
}

const clock = (time: string): string => {
  const d = new Date(time);
  return `${localDay(d)} ${[d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')}`;
};

/** A line of text each: when, which session, what, and how it was decided */
export function auditText(lines: readonly AuditLine[]): string {
  const users = new Set(lines.map((l) => l.user)).size > 1;
  return lines
    .map((l) => {
      const [what, how] = said(l);
      return [clock(l.time), ...(users ? [l.user.padEnd(10)] : []), (l.session ?? '').slice(0, 8).padEnd(8), l.source.padEnd(8), `${what}${how ? `: ${how}` : ''}`].join('  ');
    })
    .join('\n');
}

const COLUMNS = ['time', 'user', 'app', 'source', 'event', 'session', 'parent', 'run', 'folder', 'origin', 'mode', 'model', 'provider', 'tool', 'target', 'decision', 'by', 'rule', 'hook', 'from', 'scope', 'ok', 'reason', 'ms', 'change', 'was', 'value'] as const;

export function auditCsv(lines: readonly AuditLine[]): string {
  return [csvRow([...COLUMNS, 'count']), ...lines.map((l) => csvRow([...COLUMNS.map((c) => l[c]), Object.entries(l.count ?? {}).map(([k, n]) => `${k}=${n}`).join(' ')]))].join('\n');
}
