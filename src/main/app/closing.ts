// Closing the window and quitting. On a Mac the window only hides and the sessions go on, as other apps do it; elsewhere
// closing it quits. Quitting cuts every run, so it asks first while any session works. src/main/index.ts passes the
// Electron side in (test/closing.js stand-ins).

interface Cancelable {
  preventDefault(): void;
}

export interface ClosingDeps {
  /** Closing the window hides it (macOS) */
  hides: boolean;
  hide(): void;
  /** How many sessions have a run going */
  working(): number;
  /** Asks the user; true: quit anyway */
  ask(message: string, detail: string): Promise<boolean>;
  /** Ends the runs and runs the quit handlers; the app quits after it */
  finish(): Promise<void>;
  quit(): void;
}

export interface Closing {
  /** The window's 'close' event */
  windowClose(e: Cancelable): void;
  /** The app's 'before-quit' event */
  beforeQuit(e: Cancelable): void;
  /** Quits without a question: the system shuts down, or a signal ended the app and nobody is there to answer */
  now(): void;
}

export function createClosing(d: ClosingDeps): Closing {
  /** 'asking': the question is up. 'ending': the handlers run. 'ended': the next quit goes through */
  let state: 'open' | 'asking' | 'ending' | 'ended' = 'open';
  let silent = false;

  const end = (): void => {
    state = 'ending';
    void d.finish().finally(() => {
      state = 'ended';
      d.quit();
    });
  };

  return {
    windowClose(e) {
      if (state === 'ended') return;
      e.preventDefault();
      if (state !== 'open') return;
      if (d.hides) d.hide();
      else d.quit();
    },
    beforeQuit(e) {
      if (state === 'ended') return;
      e.preventDefault();
      if (state === 'ending') return;
      const n = d.working();
      if (!n || silent) return end();
      if (state === 'asking') return;
      state = 'asking';
      void d
        .ask(`${n === 1 ? '1 session is' : `${n} sessions are`} working. Quit anyway?`, `${n === 1 ? 'Its work stops' : 'Their work stops'} here. Your messages and drafts are kept.`)
        .catch(() => true)
        .then((yes) => {
          if (state !== 'asking') return; // ended without an answer meanwhile
          if (yes) end();
          else state = 'open';
        });
    },
    now() {
      silent = true;
      d.quit();
    },
  };
}
