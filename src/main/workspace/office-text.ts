// The text of a Word, Excel or PowerPoint file, to compare two versions of it in the Diff pane: headings, paragraphs, a line
// for each cell. The pane asks for the same versions at every change of the session, so the last ones are kept.

import type { TrackedLines } from '../../shared/types';
import { extensionOf, officeRun } from '../office';
import { type Mark, markOf } from './snapshots';

const KEPT = 40;
/** A text, and which pieces of its lines are tracked changes */
export interface Lines {
  text: string;
  tracked?: TrackedLines;
}
const texts = new Map<Mark, Promise<Lines | null>>();

/** null: it cannot be read (locked, damaged) */
export function officeLines(file: string, bytes: Buffer): Promise<Lines | null> {
  const mark = markOf(bytes);
  const text = texts.get(mark) ?? officeRun({ do: 'text', ext: extensionOf(file).slice(1), room: 1_500_000 }, [bytes]).then((a) => (a.text === undefined ? null : { text: a.text, tracked: a.tracked }), () => null);
  // (the one asked for last goes last, so that the oldest is dropped)
  texts.delete(mark);
  texts.set(mark, text);
  if (texts.size > KEPT) texts.delete(texts.keys().next().value!);
  return text;
}

export const officeText = async (file: string, bytes: Buffer): Promise<string | null> => (await officeLines(file, bytes))?.text ?? null;
