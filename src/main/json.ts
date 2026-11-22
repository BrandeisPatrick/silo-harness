// Guards for values read from JSON files (settings, config, provider entries). No dependencies, so the command-line
// tool can load the modules that use them without the rest of the app.

/** An object that is not an array (what a JSON object parses to). */
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A tool call's arguments as an object: none is {}, a JSON value that is not an object is { value }, text that is not
 * JSON stays visible as { _raw }. */
export function parseArgs(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return isRecord(v) ? v : { value: v };
  } catch {
    return { _raw: raw };
  }
}

/** A count, a duration or a price: a finite number of 0 or more; else undefined */
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
