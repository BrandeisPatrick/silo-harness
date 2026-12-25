// What the window said about a turn beside the conversation: why a run ended, what a hook or a compaction did. Kept
// with the session, so an error that came while another one was on screen is there when it is opened, and after a
// relaunch. No model is sent any of it.

import type { SessionNote, TranscriptItem } from '../../shared/types';

/** `turn`: the place of its turn's user message among those the transcript shows (as in Session.turnTimes), which compaction and fork leave as they are; -1: before the first */
export type StoredNote = SessionNote & { turn: number };

/** A session keeps this many, the newest */
const MAX_NOTES = 200;

export function addNote(notes: StoredNote[] | undefined, note: StoredNote): StoredNote[] {
  return [...(notes ?? []), note].slice(-MAX_NOTES);
}

/** The transcript with the notes in it, each at the end of its turn. */
export function withNotes(items: TranscriptItem[], notes: StoredNote[] | undefined): TranscriptItem[] {
  if (!notes?.length) return items;
  const out: TranscriptItem[] = [];
  const left = [...notes];
  let turn = -1;
  const due = (before: number) => {
    while (left.length && left[0].turn < before) {
      const { turn: _turn, ...note } = left.shift()!;
      out.push({ role: 'note', ...note });
    }
  };
  for (const it of items) {
    if (it.role === 'user') due(++turn);
    out.push(it);
  }
  due(Infinity);
  return out;
}
