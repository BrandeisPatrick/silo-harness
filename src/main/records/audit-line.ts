// What a line of the audit log says a tool call was about: a path, a host or a command, short and with no secret in it.
// Never what was asked, searched for, typed or written: the conversation has that. A command is told in full, but for the
// contents it writes into a file and the middle of a very long one; then the line says how much is missing.

import { createHash } from 'node:crypto';
import path from 'node:path';
import { SECRET_ENV_NAME, scrub } from '../platform';

const MOST = 300;
/** Assignments and options that carry a secret by their name: API_KEY=…, --token … */
const ASSIGNED = /\b([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s"']+)/g;
const OPTION = /(--?[\w-]*(?:key|token|secret|password|passwd)[\s=]+)("[^"]*"|'[^']*'|[^\s"'-][^\s"']*)/gi;
/** … and in a script: password = '…', "api_key": "…", IDENTIFIED BY '…' */
const IN_SCRIPT = /(\b\w*(?:api_?key|access_?key|private_?key|token|secret|password|passwd)["']?\s*[:=]\s*|\b(?:identified\s+by|password)\s+)("[^"\n]*"|'[^'\n]*')/gi;

const hidden = (text: string): string =>
  scrub(text)
    .replace(ASSIGNED, (all, name: string) => (SECRET_ENV_NAME.test(name) ? `${name}=…` : all))
    .replace(OPTION, '$1…')
    .replace(IN_SCRIPT, '$1…');

const oneLine = (text: string): string =>
  text
    .replace(/\s*\n\s*/g, ' ⏎ ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim();

/** One line, at most `most` characters, secrets hidden */
export function short(text: string, most = MOST): string {
  const one = oneLine(hidden(text));
  return one.length > most ? `${one.slice(0, most)}…` : one;
}

// ---------- A command ----------

/** Of a longer command its beginning and its end are told: what comes last ran too */
const COMMAND = { most: 600, start: 400, end: 180 };

/** A here-document: <<EOF, the rest of that line, and the lines down to EOF */
const HERE_DOCUMENT = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][\w-]*)\1([^\n]*)\n(?:((?:[\s\S]*?\n)??)[ \t]*\2(?=\n|$)|([\s\S]*)$)/g;
/** Programs that run the text they are given: a shell, an interpreter, a database's client, a shell elsewhere */
const RUNS = '(?:sh|bash|zsh|dash|ksh|fish|ash|python[\\d.]*|node|deno|bun|tsx|ts-node|ruby|perl|php|lua|osascript|swift|Rscript|R|tclsh|psql|mysql|mariadb|sqlite3|sqlcmd|duckdb|mongosh?|redis-cli|ssh|source|eval|xargs)';
const RUNS_IT = new RegExp(`(?:^|[\\s;&|(\`"])(?:[\\w.~/-]*/)?${RUNS}(?=$|[\\s;&|)<"])|(?:^|[;&|(])\\s*\\.\\s`);

/**
 * Whether the lines of a here-document ran: a shell or an interpreter reads them (bash <<EOF, cat <<EOF | sh), or they go
 * into a file that the same command starts. Else they are what a file, a commit or a message says. `line`: the one it is
 * opened on; `after`: what follows it.
 */
function ran(line: string, after: string): boolean {
  if (RUNS_IT.test(line)) return true;
  const files = [...line.matchAll(/(?:>\|?|\btee\s+(?:-a\s+)?)\s*(["']?)([^\s"'<>|;&]+)\1/g)].map((m) => path.basename(m[2]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return files.some((f) => new RegExp(`(?:^|[\\s;&|(/])(?:${RUNS}|\\.|chmod)\\s[^\\n;|&]*${f}(?![\\w.-])|(?:^|[\\n;&|(])\\s*[\\w.~/-]*/${f}(?![\\w.-])`).test(after));
}

/** Stands for lines that are left out, while what is kept is counted */
const GAP = '\ue000';

/**
 * A command as the log tells it: secrets hidden, without the contents it writes, and of a long one the beginning and the
 * end. Where something is left out it says how much, with the SHA-256 of the whole. That is of the text with its secrets
 * hidden: of the real one it would let anybody try passwords on it.
 */
export function commandText(command: string): string {
  const whole = hidden(command);
  let text = whole.replace(HERE_DOCUMENT, (all: string, _q, _end, _rest, lines: string | undefined, open: string | undefined, at: number) => {
    const body = lines ?? open ?? '';
    const start = all.indexOf('\n') + 1;
    // (a line that ends with \ goes on in the next)
    const line = whole.slice(0, at + start - 1).split(/(?<!\\)\n/).pop() ?? '';
    if (!body.trim() || ran(line, whole.slice(at + all.length))) return all;
    const kept = body.endsWith('\n') ? 1 : 0;
    return `${all.slice(0, start)}${GAP}${all.slice(start + body.length - kept)}`;
  });
  if (text.length > COMMAND.most) text = `${text.slice(0, COMMAND.start)} ${GAP} ${text.slice(-COMMAND.end)}`;
  const told = oneLine(text).replaceAll(GAP, '…');
  if (!text.includes(GAP)) return told;
  const left = whole.length - text.replace(new RegExp(` ${GAP} |${GAP}`, 'g'), '').length;
  return `${told} [${left} of ${whole.length} characters left out, SHA-256 of the whole ${createHash('sha256').update(whole, 'utf8').digest('hex')}]`;
}

/** The host of an address, with its port; '' when it is none */
export function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
}

/** Tools that say what they are about in a field of their own (a session's name is words from its conversation: only its id is kept) */
const FIELD: Record<string, string> = { skill: 'name', session_send: 'to', session_read: 'id', session_merge: 'id', session_spawn: 'agent', schedule_update: 'id', schedule_delete: 'id', flow_start: 'name' };

/** What a call was about; '' when it is about nothing that can be said without its contents */
export function targetOf(tool: string, args: unknown): string {
  const a = args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
  const text = (k: string): string => (typeof a[k] === 'string' ? (a[k] as string) : '');
  if (Object.hasOwn(FIELD, tool)) return /\s/.test(text(FIELD[tool])) ? '' : short(text(FIELD[tool]), 120);
  if (text('command')) return commandText(text('command'));
  if (text('url')) return hostOf(text('url'));
  const file = text('path') || text('file_path');
  return file ? short(file) : '';
}
