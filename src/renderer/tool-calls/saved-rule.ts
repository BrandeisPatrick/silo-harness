// The line under a call that was "always allowed": a rule for good was saved, so it is said where it happened, with Undo.
// It is no part of the calls around it and does not fold with the turn.

import { cleanError } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';

/** `words`: "Always allowed npm in this project"; `changed` runs after the rule was taken back and the button is gone */
export function savedRule(id: string, words: string, changed: () => Promise<void>): HTMLElement {
  const el = document.createElement('div');
  el.className = 'rule-saved';
  const text = document.createElement('span');
  text.textContent = `${words}.`;
  const undo = document.createElement('button');
  undo.type = 'button';
  undo.className = 'btn sm';
  undo.innerHTML = `${icon('undo', 14)}<span>Undo</span>`;
  undo.onclick = async () => {
    undo.disabled = true;
    try {
      await rpc('approval.undo', id);
      text.textContent = 'Undone. The next one asks again.';
      undo.remove();
      await changed();
    } catch (err) {
      undo.disabled = false;
      if (document.activeElement === document.body) undo.focus();
      text.textContent = `Couldn't undo: ${cleanError(err)}`;
    }
  };
  el.append(text, undo);
  return el;
}
