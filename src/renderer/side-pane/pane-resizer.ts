// The rail at the side pane's left edge: dragged, it sets the pane's width (kept in localStorage 'browserWidth'), and a
// double click gives the pane its own width back. The chat always keeps a column that can be read.

const PANE_MIN = 360;
const TRANSCRIPT_MIN = 320;

export interface PaneResizerDeps {
  pane: HTMLElement;
  /** The main column: the chat and the pane share its width */
  main: HTMLElement;
  rail: HTMLElement;
  /** The width changed: the native browser view follows */
  moved(): void;
}

export function createPaneResizer({ pane, main, rail, moved }: PaneResizerDeps) {
  function clampWidth(px: number): number {
    // The mods' rail sits between the transcript and the pane: what it takes is not the pane's to have.
    const mods = document.getElementById('mod-rail');
    const modsW = mods && !mods.hidden ? mods.offsetWidth : 0;
    return Math.round(Math.max(PANE_MIN, Math.min(px, main.clientWidth - TRANSCRIPT_MIN - rail.offsetWidth - modsW)));
  }
  function setWidth(px: number | null): void {
    if (px === null) pane.style.removeProperty('--browser-w');
    else pane.style.setProperty('--browser-w', `${clampWidth(px)}px`);
  }
  /** The room changed: a width the user chose is held to it again */
  function refit(): void {
    const stored = pane.style.getPropertyValue('--browser-w');
    if (stored) setWidth(parseFloat(stored));
    moved();
  }
  window.addEventListener('resize', refit);

  rail.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    rail.setPointerCapture(e.pointerId);
    rail.classList.add('dragging');
    document.body.classList.add('resizing');
    const startX = e.clientX;
    const startW = pane.getBoundingClientRect().width;
    const move = (ev: PointerEvent) => {
      setWidth(startW + (startX - ev.clientX));
      moved();
    };
    const up = (ev: PointerEvent) => {
      if (rail.hasPointerCapture(ev.pointerId)) rail.releasePointerCapture(ev.pointerId);
      rail.removeEventListener('pointermove', move);
      rail.removeEventListener('pointerup', up);
      rail.removeEventListener('pointercancel', up);
      rail.classList.remove('dragging');
      document.body.classList.remove('resizing');
      moved();
      try {
        localStorage.setItem('browserWidth', String(Math.round(pane.getBoundingClientRect().width)));
      } catch {
        /* ignore */
      }
    };
    rail.addEventListener('pointermove', move);
    rail.addEventListener('pointerup', up);
    rail.addEventListener('pointercancel', up);
  });
  rail.addEventListener('dblclick', () => {
    setWidth(null);
    try {
      localStorage.removeItem('browserWidth');
    } catch {
      /* ignore */
    }
    requestAnimationFrame(moved);
  });

  return { setWidth, refit };
}
