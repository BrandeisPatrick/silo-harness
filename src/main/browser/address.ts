// What a typed address becomes. A file of its own, free of Electron: the browser tools need it, and the tool set they
// are in loads without the window too (src/main/run.ts).

/**
 * What the URL bar (and browser_navigate) makes of what was typed: a URL as it is, a path relative to the current
 * page, a bare host with https://, anything else a DuckDuckGo search.
 */
export function resolveTarget(input: string, current: string): string {
  let url = input.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  const looksLikePath = /^(\.{1,2}\/|\/)/.test(url) || (/^[\w.-]+(\/[\w.-]*)*\.[a-z0-9]{1,5}(\?.*)?(#.*)?$/i.test(url) && !/\.(com|org|net|io|dev|ai|co|edu|gov|app)(\/|$)/i.test(url));
  if (current && current !== 'about:blank' && looksLikePath) {
    try {
      return new URL(url, current).href;
    } catch {
      /* fall through */
    }
  }
  return /\s/.test(url) || !url.includes('.') ? `https://duckduckgo.com/?q=${encodeURIComponent(url)}` : `https://${url}`;
}
