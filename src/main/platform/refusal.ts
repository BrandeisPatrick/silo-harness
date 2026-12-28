// What an organisation does not allow (config/policy.ts) can come up deep in a tool. The error carries the policy's own
// sentence, so that the audit log can name the rule behind it: a text alone would not do, since any server or page can
// write one that reads the same.

/** `err`, with the sentence of the organisation's it is about */
export const asRefusal = <E extends Error>(err: E, said: string): E => Object.assign(err, { notAllowed: said });

/** That sentence, or undefined for any other error */
export function refusalIn(err: unknown): string | undefined {
  const said = err instanceof Error ? (err as { notAllowed?: unknown }).notAllowed : undefined;
  return typeof said === 'string' ? said : undefined;
}
