// The model a name typed after /model means.

export interface ModelChoices {
  /** The provider, as the settings call it and as the window shows it */
  name: string;
  label: string;
  models: string[];
  /** What the service calls some of them, by id */
  names?: Record<string, string>;
}

/**
 * The model `word` names, among those of `providers` (the session's own comes first): its id or the name it shows,
 * alone or after its provider ("work/gpt-5"), else a part that only one of them has. `several`: more than one has it.
 */
export function modelNamed(word: string, providers: ModelChoices[]): { provider: string; model: string; several?: undefined } | { several: string[] } | null {
  const like = (text: string): string => text.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const said = like(word);
  if (!said) return null;
  for (const p of providers) {
    const before = [p.name, p.label].map((n) => `${like(n)}/`).find((n) => said.startsWith(n));
    // (an id can have a "/" in it, so what stands before one need not be a provider)
    const exact = p.models.find((m) => [m, p.names?.[m] ?? m].some((n) => like(n) === said || (before && like(n) === said.slice(before.length))));
    if (exact) return { provider: p.name, model: exact };
  }
  for (const p of providers) {
    const found = p.models.filter((m) => like(m).includes(said) || like(p.names?.[m] ?? '').includes(said));
    if (found.length) return found.length === 1 ? { provider: p.name, model: found[0] } : { several: found };
  }
  return null;
}
