// The text of a Word, Excel or PowerPoint file, to compare two versions of it in the Diff pane: headings, paragraphs, a line
// for each cell. The pane asks for the same versions at every change of the session, so the last ones are kept.

import { extensionOf, officeRun } from '../office';
import { type Mark, markOf } from './snapshots';

const KEPT = 40;
const texts = new Map<Mark, Promise<string | null>>();

/** null: it cannot be read (locked, damaged) */
export function officeText(file: string, bytes: Buffer): Promise<string | null> {
  const mark = markOf(bytes);
  const text = texts.get(mark) ?? officeRun({ do: 'text', ext: extensionOf(file).slice(1), room: 1_500_000 }, [bytes]).then((a) => a.text ?? null, () => null);
  // (the one asked for last goes last, so that the oldest is dropped)
  texts.delete(mark);
  texts.set(mark, text);
  if (texts.size > KEPT) texts.delete(texts.keys().next().value!);
  return text;
}
