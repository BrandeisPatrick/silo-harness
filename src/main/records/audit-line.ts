// What a line of the audit log says a tool call was about: a path, a host or a command, short and with no secret in it.
// Never what was asked, searched for, typed or written: the conversation has that.

import { SECRET_ENV_NAME, scrub } from '../platform';

const MOST = 300;
/** Assignments and options that carry a secret by their name: API_KEY=…, --token … */
const ASSIGNED = /\b([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s"']+)/g;
const OPTION = /(--?[\w-]*(?:key|token|secret|password|passwd)[\s=]+)("[^"]*"|'[^']*'|[^\s"'-][^\s"']*)/gi;
/** What a command writes into a file or a program from the lines after it (<<EOF … EOF): a file's contents, not the command */
const HERE_DOCUMENT = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2(?=\n|$)|$)/g;

/** One line, at most `most` characters, secrets hidden */
export function short(text: string, most = MOST): string {
  const one = scrub(text)
    .replace(ASSIGNED, (all, name: string) => (SECRET_ENV_NAME.test(name) ? `${name}=…` : all))
    .replace(OPTION, '$1…')
    .replace(/\s*\n\s*/g, ' ⏎ ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim();
  return one.length > most ? `${one.slice(0, most)}…` : one;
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
  if (text('command')) return short(text('command').replace(HERE_DOCUMENT, '<<$2$3'));
  if (text('url')) return hostOf(text('url'));
  const file = text('path') || text('file_path');
  return file ? short(file) : '';
}
