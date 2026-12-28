// "Continue with ChatGPT" in the window: one sign-in at a time, started from the welcome screen's setup strip or from
// Settings → Models, which both follow it (onChange). The browser does the rest (src/main/providers/chatgpt.ts).

import type { AppConfig } from '../../shared/types';
import type { ConfirmOptions } from '../side-pane/index.js';
import { rpc } from '../rpc.js';
import { allProviders } from './provider-view.js';

let busy = false;
const watchers = new Set<() => void>();
const setBusy = (on: boolean): void => {
  busy = on;
  for (const fn of watchers) fn();
};

export const chatGptSignIn = {
  /** The browser has it: the window waits */
  busy: (): boolean => busy,
  onChange: (fn: () => void): void => void watchers.add(fn),
  cancel: (): void => void rpc('chatgpt.cancel').catch(() => undefined),
  /** Rejects with why it failed; giving it up is no failure. The first time, a note says that the plan is now in use. */
  async start(confirm: (o: ConfirmOptions) => Promise<boolean>, another = false): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const { welcome } = await rpc('chatgpt.signIn', another);
      if (welcome) void confirm({ title: "You're using your ChatGPT plan", description: "Silo's requests now use it. See your usage, or set a limit for Silo, in ChatGPT's settings.", confirmLabel: 'Got it', icon: 'circle-check', notice: true });
    } catch (err) {
      if (!/Sign-in cancelled/.test(String(err))) throw err;
    } finally {
      setBusy(false);
    }
  },
};

/** No ChatGPT plan is in use or ready to be: the window offers one. */
export const offersChatGpt = (config: AppConfig): boolean => !config.providerView?.noChatGpt && !allProviders(config).some((p) => p.type === 'chatgpt' && p.key !== 'missing');
