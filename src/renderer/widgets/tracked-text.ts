// The tracked changes in a Word document's lines, as the Diff pane draws them. The main process says where they are
// (docx-lines.ts): the text has marks for them, {++added++}(who), and somebody may have typed the same.

import type { ChangeDiff } from '../../shared/types';
import { escapeHtml } from '../dom.js';
import type { DiffRow } from './diff.js';

/** The line with its changes; null: there are none in it. A removed line has its number in the text from before, any other in the one now */
export function trackedHtml(tracked: ChangeDiff['tracked'], { kind, no }: DiffRow): string | null {
  const parts = tracked?.[kind === 'del' ? 'original' : 'current'][no ?? 0];
  return parts?.map(({ text, change, by }) => (change ? `<${change}${by ? ` title="${change === 'ins' ? 'Added' : 'Taken out'} by ${escapeHtml(by)}"` : ''}>${escapeHtml(text)}</${change}>` : escapeHtml(text))).join('') ?? null;
}
