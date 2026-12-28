// Undo beside a changed line of the Diff pane: one button that goes with the line under the pointer (or the keyboard's),
// marks the lines it is about, and undoes that change alone. The line under the diff then offers to put it back.

import type { ChangePart } from '../../shared/types';
import { basename, escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import type { Row } from './diff-comments-model.js';
import { partAt } from './diff-undo-model.js';

export interface DiffUndoOptions {
  undo: (part: ChangePart) => Promise<void>;
  putBack: () => Promise<void>;
}

export interface DiffUndo {
  /** The diff on screen now, if one change of it can be undone */
  attach(shown: { rows: Row[]; el: HTMLElement } | null): void;
  /** The line the pointer or the keyboard is on */
  follow(line: HTMLElement): void;
  /** A change of this file was undone (null: nothing to put back any more) */
  undone(relPath: string | null): void;
  /** "Undid a change in …", with the button that puts it back */
  bar: HTMLElement;
}

export function createDiffUndo(o: DiffUndoOptions): DiffUndo {
  let shown: { rows: Row[]; el: HTMLElement } | null = null;
  let busy = false;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn sm du-undo';
  button.innerHTML = `${icon('undo', 12)}<span>Undo</span>`;

  const own = () => {
    const line = button.closest<HTMLElement>('.line');
    return line && shown ? partAt(shown.rows, Number(line.dataset.i)) : null;
  };
  const mark = (on: boolean): void => {
    shown?.el.querySelectorAll('.du-part').forEach((l) => l.classList.remove('du-part'));
    const p = on ? own() : null;
    if (p) for (let i = p.from; i < p.to; i++) shown!.el.querySelector(`.line[data-i="${i}"]`)?.classList.add('du-part');
  };
  for (const [event, on] of [['mouseenter', true], ['mouseleave', false], ['focus', true], ['blur', false]] as const) button.addEventListener(event, () => mark(on));
  button.onclick = async () => {
    const p = own();
    if (!p || busy) return;
    busy = true;
    try {
      await o.undo(p.part);
    } finally {
      busy = false;
    }
  };

  const bar = document.createElement('div');
  bar.className = 'du-bar';
  bar.hidden = true;
  bar.innerHTML = `<span class="du-said" role="status"></span><button type="button" class="btn sm du-back">Put it back</button>`;
  bar.querySelector<HTMLButtonElement>('.du-back')!.onclick = () => void o.putBack();

  return {
    attach(next) {
      // The keyboard goes on from the line's +, in the new diff too
      if (document.activeElement === button) button.closest('.line')?.querySelector<HTMLElement>('.dc-add')?.focus({ preventScroll: true });
      button.remove();
      shown = next;
    },
    follow(line) {
      if (button.parentElement === line || !shown) return;
      const p = partAt(shown.rows, Number(line.dataset.i));
      if (!p) {
        if (document.activeElement !== button) button.remove();
        return;
      }
      const n = p.to - p.from;
      button.setAttribute('aria-label', `Undo this change (${n} line${n === 1 ? '' : 's'})`);
      line.append(button);
    },
    undone(relPath) {
      bar.hidden = relPath === null;
      if (relPath !== null) bar.querySelector('.du-said')!.innerHTML = `Undid a change in <span title="${escapeHtml(relPath)}">${escapeHtml(basename(relPath))}</span>`;
    },
    bar,
  };
}
