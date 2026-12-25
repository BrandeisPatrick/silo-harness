// What a fork has of its own. `seedLength` says how many of its live messages came from its source, and `seeded` the
// same of the messages each of its compactions folded, so what came after the split can be told apart however often the
// fork compacted or was rewound since (the store lowers the number on a rewind).

import type { Msg, Session } from './sessions';

/**
 * The first `cut` messages are about to be folded into a brief: counts the seed anew and returns how many of the folded
 * ones came from the source (undefined: no fork). A brief of the source's messages alone still belongs to the seed.
 */
export function foldSeed(s: Pick<Session, 'seedLength'>, cut: number): number | undefined {
  const seed = s.seedLength;
  if (seed === undefined) return undefined;
  s.seedLength = seed >= cut ? seed - cut + 1 : 0;
  return Math.min(seed, cut);
}

/** The messages a session has of its own, the folded ones too: a fork's since it split off, any other's all. */
export function ownMessages(s: Pick<Session, 'messages' | 'compactions' | 'seedLength'>): Msg[] {
  return [...(s.compactions ?? []).flatMap((c) => c.folded.slice(c.seeded ?? 0)), ...s.messages.slice(s.seedLength ?? 0)];
}

/** Up to 0.23 a fork kept the number it split off with, whatever it folded: counts it again when such a one is read. */
export function countSeed(s: Session): void {
  if (s.seedLength === undefined) return;
  for (const c of s.compactions ?? []) c.seeded ??= c.createdAt <= s.createdAt ? c.folded.length : foldSeed(s, c.folded.length);
  // Rewound to before the split: where to is not known any more
  if (s.seedLength > s.messages.length) s.seedLength = 0;
}
