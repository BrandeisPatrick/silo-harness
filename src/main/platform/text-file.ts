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
