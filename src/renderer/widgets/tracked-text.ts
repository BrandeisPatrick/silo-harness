// The tracked changes in a Word document's text, as the Diff pane gets it: {++added++} and {--taken out--}, with (who)
// right behind each once more than one person changed the document (docx-read.ts in the main process).

export interface TrackedPart {
  text: string;
  change?: 'ins' | 'del';
  by?: string;
}

const MARK = /\{(\+\+|--)([^]*?)\1\}/g;
const NAME = /^\(([^()\n]*)\)/;

/** Whether the marks in one version of a document say who: each of them does then, and brackets that follow one are no text */
export function saysWho(lines: string[]): boolean {
  let some = false;
  for (const line of lines) {
    for (const m of line.matchAll(MARK)) {
      if (!NAME.test(line.slice(m.index + m[0].length))) return false;
      some = true;
    }
  }
  return some;
}

/** A line in its parts: text as it stands, text that was added, text that was taken out */
export function trackedParts(line: string, who: boolean): TrackedPart[] {
  const parts: TrackedPart[] = [];
  let at = 0;
  for (const m of line.matchAll(MARK)) {
    if (m.index > at) parts.push({ text: line.slice(at, m.index) });
    at = m.index + m[0].length;
    const name = who ? NAME.exec(line.slice(at)) : null;
    at += name?.[0].length ?? 0;
    parts.push({ text: m[2], change: m[1] === '--' ? 'del' : 'ins', ...(name?.[1] ? { by: name[1] } : {}) });
  }
  if (at < line.length) parts.push({ text: line.slice(at) });
  return parts;
}
