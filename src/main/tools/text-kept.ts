// What edit_file and write_file keep of a file that is there: its encoding, its Windows line ends and its UTF-8 mark.

import { allCrlf, asCrlf, BOM, decodeText, type TextEncoding } from '../platform';

/**
 * The file as text for edit_file, in the encoding it is written back in: every byte outside the replaced text stays as it
 * is. A file that is not UTF-8 is edited as Latin-1 as long as the edits' own text (`edits`) has a byte for each of its characters.
 */
export function textToEdit(raw: Buffer, file: string, edits: string): { data: string; encoding: TextEncoding } {
  const refuse = (why: string) => new Error(`${file} ${why} Nothing was written.`);
  if ((raw[0] === 0xff && raw[1] === 0xfe) || (raw[0] === 0xfe && raw[1] === 0xff)) throw refuse('is UTF-16 text, which edit_file cannot change. Change it with a command that knows its encoding.');
  const { text, encoding } = decodeText(raw);
  const odd = edits.match(/[^\u0000-\u00ff]/u)?.[0];
  if (encoding === 'latin1' && odd) {
    throw refuse(`is not UTF-8 text, and the edit has "${odd}", which has no single byte to write there. ${odd === '\ufffd' ? 'That stands for a byte that could not be shown: leave it out of old_string and new_string.' : 'Use plain characters, or change the file with a command that knows its encoding.'}`);
  }
  return { data: text, encoding };
}

/**
 * What write_file writes over a file: its Windows line ends and its UTF-8 mark stay. read_file shows neither, so the model
 * cannot have meant to drop them; the result says what was kept, and content with line ends of its own is written as it is.
 */
export function likeBefore(before: Buffer, content: string): { data: Buffer; kept: string } {
  const { text } = decodeText(before);
  const kept: string[] = [];
  if (allCrlf(text) && content.includes('\n') && !content.includes('\r')) {
    content = asCrlf(content);
    kept.push('CRLF line ends');
  }
  if (text.startsWith(BOM) && !content.startsWith(BOM)) {
    content = BOM + content;
    kept.push('UTF-8 byte order mark');
  }
  return { data: Buffer.from(content), kept: kept.length ? ` (kept its ${kept.join(' and ')})` : '' };
}
