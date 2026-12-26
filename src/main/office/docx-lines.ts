// The lines of a Word document, to compare two versions of it in the Diff pane: the text as read_file has it, line for line,
// and beside it which pieces of a line are tracked changes, since somebody may have typed a mark such as {++. Two things
// differ from what a model reads, so that a line is the same when nobody changed it: a change over several lines has its
// marks in each, and a change says whose it is also where one person made them all.

import type { TrackedLines, TrackedPart } from '../../shared/types';
import { readDocx } from './docx-read';
import type { Zip } from './zip';

/** Everything in it that is text, at most `room` characters */
export function linesToCompare(zip: Zip, main: string, room: number): { text: string; tracked?: TrackedLines } {
  const { head, lines, editors } = readDocx(zip, main, true);
  const out: string[] = [];
  const tracked: TrackedLines = {};
  let wide = 0;
  /** A row of a table, whose cells have signs around them (tableText), as a line */
  const asLine = (l: string): string => {
    if (l === '\x06') return `|${' --- |'.repeat(wide)}`;
    if (!l.startsWith('\x07')) return l.replace(/[\x06\x07]/g, ' ');
    const cells = l.slice(1).split('\x07');
    wide = cells.length;
    return `| ${cells.map((c) => c.replace(/\|/g, '\\|').replace(/\x06/g, '<br>')).join(' | ')} |`;
  };
  for (const l of [...head.filter((h) => /^(Header|Footer): /.test(h)).map((h) => `[${h}]`), ...lines]) {
    const parts = partsOf(asLine(l), editors);
    const text = parts.map(marked).join('');
    if (text.length > room) {
      out.push(text.slice(0, room));
      break;
    }
    room -= text.length + 1;
    if (parts.some((p) => p.change)) tracked[out.push(text)] = parts;
    else out.push(text);
    if (room < 0) break;
  }
  return { text: out.join('\n'), ...(Object.keys(tracked).length ? { tracked } : {}) };
}

/** The pieces between the signs of changed() in parts.ts */
function partsOf(line: string, editors: string[]): TrackedPart[] {
  const parts: TrackedPart[] = [];
  const add = (text: string, more: Omit<TrackedPart, 'text'> = {}) => {
    const plain = text.replace(/[\x01\x02]/g, '~~').replace(/[\x03-\x05]/g, '');
    if (plain) parts.push({ text: plain, ...more });
  };
  let at = 0;
  for (const m of line.matchAll(/\x03([ID])(\d*)\x04([^\x05]*)\x05/gi)) {
    add(line.slice(at, m.index));
    const by = m[2] ? editors[Number(m[2])] : undefined;
    add(m[3], { change: /i/i.test(m[1]) ? 'ins' : 'del', ...(by ? { by } : {}) });
    at = m.index + m[0].length;
  }
  add(line.slice(at));
  return parts;
}

const marked = ({ text, change, by }: TrackedPart): string => {
  const mark = change === 'ins' ? '++' : '--';
  return change ? `{${mark}${text}${mark}}(${by ?? 'somebody'})` : text;
};
