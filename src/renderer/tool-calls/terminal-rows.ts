// What the rows of the Terminal pane's tools say: their results taken apart (terminal_run, _read, _list, _stop).

import { escapeHtml } from '../dom.js';
import { clip, outBlock } from './blocks.js';
import { type Args, tabArg } from './labels.js';
import { stripCwd } from './paths.js';
import { plural, short } from './tool-labels.js';

interface TerminalRun {
  tab: string;
  output: string;
  /** "0", "1", … or "unknown" once the command finished */
  code: string | null;
  /** "15 s" when the command was still running at the timeout */
  runningAfter: string | null;
  /** The shell itself exited */
  shellExit: string | null;
  /** A shell without integration: output captured once it went quiet, exit code unknown */
  noIntegration: boolean;
}

/** terminal_run's result: "[terminal tab-2 (zsh)]\n<output>\n[exit code: 0]", or one of its other last lines. */
export function terminalRunParts(result: string): TerminalRun {
  let rest = result;
  let tab = '';
  const head = /^\[terminal (\S+) \([^)\n]*\)\]\n?/.exec(rest);
  if (head) {
    tab = head[1];
    rest = rest.slice(head[0].length);
  }
  const r: TerminalRun = { tab, output: rest, code: null, runningAfter: null, shellExit: null, noIntegration: false };
  const tail = /(?:^|\n)\[([^\]\n]*)\]\s*$/.exec(rest);
  if (!tail) return r;
  let m: RegExpExecArray | null;
  if ((m = /^exit code: (.+)$/.exec(tail[1]))) r.code = m[1].trim();
  else if ((m = /^still running after ([\d.]+ ?s)\b/.exec(tail[1]))) r.runningAfter = m[1];
  else if ((m = /^the shell exited with code (-?\d+)/.exec(tail[1]))) r.shellExit = m[1];
  else if (/^output stopped; exit code unknown/.test(tail[1])) r.noIntegration = true;
  else return r;
  r.output = rest.slice(0, tail.index);
  return r;
}

/** terminal_read's result: "[terminal tab-2 (zsh) · running: npm run dev · cwd ~/x]\n<lines>". */
function terminalReadParts(result: string): { tab: string; body: string; empty: boolean } {
  const nl = result.indexOf('\n');
  const m = /^\[terminal (\S+) \([^)]*\)(?: · .*)?\]$/.exec(nl < 0 ? result : result.slice(0, nl));
  const body = m ? (nl < 0 ? '' : result.slice(nl + 1)) : result;
  return { tab: m ? m[1] : '', body, empty: !body.trim() || body.trim() === '(the screen is empty)' };
}

const countLines = (s: string): number => (s.trim() ? s.replace(/\n$/, '').split('\n').length : 0);

export function terminalMeta(name: string, a: Args, r: string): string[] {
  switch (name) {
    case 'terminal_run': {
      const p = terminalRunParts(r);
      const parts = p.tab ? [escapeHtml(p.tab)] : [];
      const n = countLines(p.output);
      if (p.runningAfter) parts.push('still running');
      else if (p.shellExit !== null) parts.push(`shell exited (${escapeHtml(p.shellExit)})`);
      else if (p.noIntegration) parts.push('exit code unknown');
      else if (p.code !== null && /^-?\d+$/.test(p.code) && p.code !== '0') parts.push(`<span class="meta-err">exit ${escapeHtml(short(p.code, 24))}</span>`);
      else if (p.code !== null) parts.push(`${p.code === '0' ? 'exit 0' : 'done'}${n ? ` · ${plural(n, 'line')}` : ''}`);
      else if (n) parts.push(plural(n, 'line'));
      return parts;
    }
    case 'terminal_read': {
      const p = terminalReadParts(r);
      const parts = p.tab && !tabArg(a) ? [escapeHtml(p.tab)] : [];
      parts.push(p.empty ? 'empty screen' : plural(countLines(p.body), 'line'));
      return parts;
    }
    case 'terminal_list': {
      const n = /^No terminal tabs/.test(r.trim()) ? 0 : countLines(r);
      return [n ? plural(n, 'tab') : 'no tabs'];
    }
    case 'terminal_stop':
      return ['sent Ctrl-C'];
    default:
      return [];
  }
}

/** The body of a finished terminal_* row (errors and denials are handled before). */
export function terminalBody(name: string, body: HTMLElement, r: string): void {
  const note = (text: string) => body.insertAdjacentHTML('beforeend', `<div class="tool-note">${escapeHtml(text)}</div>`);
  if (name === 'terminal_run') {
    const p = terminalRunParts(r);
    const output = stripCwd(p.output).replace(/\n$/, '');
    if (output.trim()) body.appendChild(outBlock(clip(output)));
    else if (p.shellExit === null) note(p.runningAfter ? 'No output yet' : 'No output');
    const tab = p.tab || 'its tab';
    if (p.runningAfter) note(`Still running in ${tab} after ${p.runningAfter}`);
    else if (p.shellExit !== null) note(`The shell in ${tab} exited with code ${p.shellExit}.`);
    else if (p.noIntegration) note('Exit code unknown: this shell has no shell integration.');
  } else if (name === 'terminal_read') {
    const p = terminalReadParts(r);
    if (p.empty) note('The screen is empty');
    else body.appendChild(outBlock(clip(stripCwd(p.body).replace(/\n$/, ''))));
  } else if (name === 'terminal_list') {
    if (/^No terminal tabs/.test(r.trim()) || !r.trim()) note('No terminal tabs are open');
    else body.appendChild(outBlock(clip(r.replace(/\n$/, ''))));
  } else if (r.trim()) note(r.trim());
}
