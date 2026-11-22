// Guards for values read from JSON files (settings, config, provider entries). No dependencies, so the command-line
// tool can load the modules that use them without the rest of the app.

/** An object that is not an array (what a JSON object parses to). */
export const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A count, a duration or a price: a finite number of 0 or more; else undefined */
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
