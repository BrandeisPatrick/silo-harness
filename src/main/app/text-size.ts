// Settings → Appearance → Text size: the zoom of the app's own window, which the View menu's items (⌘+, ⌘− and ⌘0) step
// through too. The pages in the Browser pane keep a zoom of their own (browser/zoom.ts).

import type { AppConfig } from '../../shared/types';
import { TEXT_SIZES } from '../config';

export type TextSize = NonNullable<AppConfig['textSize']>;

/** The size that is set, in percent; 100 when none is, or none of the five */
export const textSizeOf = (cfg: Pick<AppConfig, 'textSize'>): TextSize => TEXT_SIZES.find((s) => s === cfg.textSize) ?? 100;

/** One step on; at the ends it stays */
export function nextTextSize(now: TextSize, change: 'in' | 'out' | 'reset'): TextSize {
  if (change === 'reset') return 100;
  const at = TEXT_SIZES.indexOf(now) + (change === 'in' ? 1 : -1);
  return TEXT_SIZES[Math.max(0, Math.min(TEXT_SIZES.length - 1, at))];
}

/** Where the three window buttons of macOS go: the bar they are in is 45 points high at 100 %, and grows with the text */
export const windowButtonsAt = (size: TextSize): { x: number; y: number } => ({ x: 14, y: Math.round((22 * size) / 100) - 7 });

/** What the page measured, in points of the window: what lies over the page (the Browser pane's view) is placed in those */
export const inWindow = <T extends { x: number; y: number; width: number; height: number }>(b: T, zoom: number): T => ({ ...b, x: b.x * zoom, y: b.y * zoom, width: b.width * zoom, height: b.height * zoom });

export interface TextSizeWindow {
  isDestroyed(): boolean;
  webContents: { setZoomFactor(factor: number): void };
  setWindowButtonPosition?(at: { x: number; y: number }): void;
}

/** `win`: the app's window, when there is one. The size it has is the setting's; the keys change that */
export function createTextSize(app: { config(): Pick<AppConfig, 'textSize'>; updateConfig(change: Partial<AppConfig>): unknown; onConfig(cb: (next: AppConfig, prev: AppConfig) => void): unknown }, win: () => TextSizeWindow | null) {
  let size = textSizeOf(app.config());
  /** (also after the page is loaded again, which gives it the zoom Chromium keeps for it) */
  function apply(): void {
    const w = win();
    if (!w || w.isDestroyed()) return;
    w.webContents.setZoomFactor(size / 100);
    if (process.platform === 'darwin') w.setWindowButtonPosition?.(windowButtonsAt(size));
  }
  app.onConfig((next, prev) => {
    if (textSizeOf(next) === textSizeOf(prev)) return;
    size = textSizeOf(next);
    apply();
  });
  return {
    now: () => size,
    apply,
    /** A size that a settings.json sets stays there: then the key counts until the app is started again */
    step(change: 'in' | 'out' | 'reset'): void {
      size = nextTextSize(size, change);
      app.updateConfig({ textSize: size });
      apply();
    },
  };
}
