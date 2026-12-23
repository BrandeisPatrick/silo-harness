// The way to ChatGPT's usage page, where the user sees what their plan has used and can limit this app.

/** Texts of the main process end in "See <this address>": here a button takes its place */
const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';
const SEE = ` See ${CHATGPT_USAGE_URL}`;

export const openChatGptUsage = (): void => void window.oc.browser.openExternal(CHATGPT_USAGE_URL);

/** The text without the address, and the button that opens it; null for a text that does not name it. */
export function usageLink(text: string): { text: string; button: HTMLButtonElement } | null {
  if (!text.includes(SEE)) return null;
  const button = Object.assign(document.createElement('button'), { type: 'button' as const, className: 'btn sm', textContent: 'Manage usage', onclick: openChatGptUsage });
  return { text: text.replace(SEE, ''), button };
}
