// The welcome screen of the first start has one line for who knows Claude Code or Codex: the page that says what works
// here as there. It is gone as soon as there is a conversation, so it takes no room from anybody who works here.

import { bus } from '../bus.js';

const PAGE = 'https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/coming-from.md';

export function setupComingFrom(button: HTMLElement): void {
  button.onclick = () => void window.oc.browser.openExternal(PAGE);
  // (the list has the session on screen, and any other only once something is in it)
  bus.on('sessions', (list) => (button.hidden = list.length > 1));
}
