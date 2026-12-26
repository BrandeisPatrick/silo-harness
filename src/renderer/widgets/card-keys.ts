// When a key may say yes to a card that waits (an approval, a question, a plan). A second ⌘↵ pressed a moment too late, or
// one held down, must not answer the next card, which nobody has read yet. A click counts at once: it is aimed.

import { cardSeen } from '../dom.js';

/** How long a card has to be in view first */
const MOMENT_MS = 500;
/** Since when each waiting card has been in view */
const since = new WeakMap<HTMLElement, number>();
/** When a key last said yes to a card */
let answered = -Infinity;

const now = (): number => performance.now();
const after = (then: number): number => now() - then;

/** A card came up, or was scrolled back into view: its moment starts once it is in sight. */
export function cardShown(card: HTMLElement): void {
  since.delete(card);
  const look = (): void => {
    if (!card.isConnected || since.has(card)) return;
    if (document.visibilityState === 'visible' && cardSeen(card)) since.set(card, now());
    else setTimeout(look, 100);
  };
  look();
}

/**
 * What a key that says yes does to a card: answers it; nothing (the key is held, or came right after the yes to another
 * card); or `pass`, when the card came up just as the key was pressed for something else (to send a message).
 */
export function yesByKey(e: KeyboardEvent, card: HTMLElement): 'yes' | 'nothing' | 'pass' {
  if (e.repeat) return 'nothing';
  const at = since.get(card);
  if (at !== undefined && after(at) >= MOMENT_MS) {
    answered = now();
    return 'yes';
  }
  return after(answered) < 2 * MOMENT_MS ? 'nothing' : 'pass';
}

/** The card was in view long enough to have been read */
export const cardRead = (card: HTMLElement): boolean => after(since.get(card) ?? Infinity) >= MOMENT_MS;

/** ⌘↵ in the chat bar is still the yes to the card before: it sends nothing. */
export const stillAnswering = (e: KeyboardEvent): boolean => e.repeat || ((e.metaKey || e.ctrlKey) && after(answered) < MOMENT_MS);
