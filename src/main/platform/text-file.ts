// A file's bytes as text that gives the same bytes back. UTF-8 first. What is not valid UTF-8 (an old .ini, a Windows
// .csv) is read as Latin-1, where every byte is one character: a change to one line then leaves every other byte alone,
// whatever the file's encoding really is.

export type TextEncoding = 'utf8' | 'latin1';

export interface FileText {
  text: string;
  encoding: TextEncoding;
}

/** A zero byte near the start: not text (UTF-16 has them too) */
export const isBinary = (buf: Buffer): boolean => buf.subarray(0, 8000).includes(0);

export function decodeText(buf: Buffer): FileText {
  const text = buf.toString('utf8');
  if (Buffer.from(text, 'utf8').equals(buf)) return { text, encoding: 'utf8' };
  return { text: buf.toString('latin1'), encoding: 'latin1' };
}

/** The bytes of `text`; null when it has a character that the encoding cannot write */
export function encodeText(text: string, encoding: TextEncoding): Buffer | null {
  return encoding === 'latin1' && /[^\u0000-\u00ff]/.test(text) ? null : Buffer.from(text, encoding);
}

/** Every line of it ends in CRLF, as Windows writes them */
export const allCrlf = (text: string): boolean => text.includes('\r\n') && !/(^|[^\r])\n/.test(text);

export const asCrlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');

/** The mark at the start of a UTF-8 file, as decodeText gives it */
export const BOM = '\ufeff';

/** The text of a file a form shows, to be written back with textLike. Throws for one that is no text here (UTF-16 has zero bytes): any save would ruin it */
export function textOf(bytes: Buffer, name: string): string {
  if (isBinary(bytes)) throw new Error(`${name} is not saved as UTF-8. Save it as UTF-8 in your editor to change it here.`);
  return decodeText(bytes).text;
}

/**
 * The bytes of `next`, as the file `before` (null: a new one) is written: in its encoding, with its byte order mark, and
 * with its line ends, each line that was there with its own. A text field gives back none of these.
 */
export function textLike(before: Buffer | null, next: string, name: string): Buffer {
  if (!before) return Buffer.from(next);
  const was = textOf(before, name);
  const mark = was.startsWith(BOM) ? BOM : '';
  const lines = was.slice(mark.length).match(/[^\r\n]*(\r\n|\n|\r|$)/g)!.filter(Boolean);
  const body = (line: string) => line.replace(/[\r\n]+$/, '');
  const usual = lines.filter((l) => l.endsWith('\r\n')).length * 2 > lines.length ? '\r\n' : '\n';
  const to = (next.startsWith(BOM) ? next.slice(BOM.length) : next).replace(/\r\n?/g, '\n').split('\n');
  // The lines above and below the change are the same ones; between them, the next one that says the same is
  let below = 0;
  while (below < Math.min(lines.length, to.length - 1) && body(lines[lines.length - 1 - below]) === to[to.length - 2 - below]) below++;
  let from = 0;
  const out = to.slice(0, -1).map((line, i) => {
    const left = to.length - 1 - i;
    const at = left <= below ? lines.length - left : lines.findIndex((l, n) => n >= from && n < lines.length - below && body(l) === line);
    if (at >= 0) from = at + 1;
    return line + (at >= 0 ? lines[at].slice(line.length) || usual : usual);
  });
  const text = mark + out.join('') + to[to.length - 1];
  const bytes = encodeText(text, decodeText(before).encoding);
  if (!bytes) throw new Error(`${name} is not saved as UTF-8, and "${/[^\u0000-\u00ff]/u.exec(text)![0]}" cannot be written in it. Leave it out, or save the file as UTF-8 in your editor first.`);
  return bytes;
}
