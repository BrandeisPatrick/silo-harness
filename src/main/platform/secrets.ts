// Secrets this process has used (provider keys, OAuth tokens and codes, a search key) and the shapes secrets take in
// text: error text that quotes one is cleaned before a person, a log or a mod sees it.

const known = new Set<string>();

/** Remembers a secret, and its URL-encoded form, for `scrub`. Values shorter than six characters are not kept: they would cut ordinary words. */
export function remember(value: unknown): void {
  if (typeof value !== 'string' || value.length < 6) return;
  // Used again: to the back, so the ones dropped below are those unused longest (every OAuth refresh adds two
  // tokens, and a provider key remembered at launch must outlast them)
  for (const v of [value, encodeURIComponent(value)]) {
    known.delete(v);
    known.add(v);
  }
  while (known.size > 500) known.delete(known.values().next().value as string);
}

/** `text` with every remembered secret replaced by "…", and nothing else touched. `min`: only those this long (a local server's key may be the word "ollama") */
export function hideKnown(text: string, min = 0): string {
  let out = text;
  for (const s of known) if (s.length >= min && out.includes(s)) out = out.split(s).join('…');
  return out;
}

/** A URL's user:key@ part, and the value of a query parameter named like a key, token, secret or signature */
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi;
const URL_KEY_PARAM = /([?&][\w.-]*(?:key|token|secret|auth|sig|signature|password|passwd|pwd|credential)[\w.-]*=)[^\s&#"'<>)]+/gi;

/**
 * `text` with every remembered secret replaced by "…", and the secrets its URLs (user:key@host, ?api_key=…), Bearer
 * headers and OAuth fields carry.
 */
export function scrub(text: string): string {
  return hideKnown(String(text))
    .replace(URL_USERINFO, '$1…@')
    .replace(URL_KEY_PARAM, '$1…')
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1…')
    .replace(/\b(access_token|refresh_token|id_token|code_verifier|client_secret|code|assertion)=([^&\s"']+)/gi, '$1=…')
    .replace(/("(?:access_token|refresh_token|id_token|code_verifier|client_secret|code)"\s*:\s*)"[^"]*"/gi, '$1"…"');
}
