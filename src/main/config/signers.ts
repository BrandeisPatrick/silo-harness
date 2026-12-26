// flows.signers: which accounts may sign as what in a flow (docs/flows.md, "Who may sign"). Who signs is a word in a
// flow's file ("finance director"), and a file can be written by anybody: so the word is compared without its case, its
// spaces, what cannot be seen in it and what stands in brackets after it. Who may use it: flows/signers.ts.

import { type Check, isRecord, kind } from '../platform';

export type Signers = Record<string, string[]>;
/** Every word the list does not have */
export const ANYTHING_ELSE = '*';

/** An account's name as the system has it: one word */
export const ACCOUNT = /^[^\s,()]+$/;

/** What a flow says of who signs, as it is compared */
export const signerKey = (words: string): string => words.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\(.*$/s, '').replace(/\s+/g, ' ').trim().toLowerCase();

export const signersCheck: Check = Object.assign((v: unknown): string | null => {
  if (!isRecord(v)) return `expected { "finance director": ["account"] }, got ${kind(v)}`;
  for (const [words, who] of Object.entries(v)) {
    if (!signerKey(words) || words.includes('(')) return `"${words}": expected what the flow says of who signs, such as "finance director"`;
    if (!Array.isArray(who)) return `${words}: expected a list of accounts, such as ["mriedel"], got ${kind(who)}`;
    const bad = who.find((a) => typeof a !== 'string' || !ACCOUNT.test(a));
    if (bad !== undefined) return `${words}: ${typeof bad === 'string' ? `"${bad}" is` : `${kind(bad)} is`} not the name of an account, as \`id -un\` prints it`;
  }
  return null;
}, { schema: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string', pattern: ACCOUNT.source } } } });

/** One list over another: what the later one says of a word counts */
export function overSigners(was: Signers | undefined, now: Signers): Signers {
  const said = new Set(Object.keys(now).map(signerKey));
  return { ...Object.fromEntries(Object.entries(was ?? {}).filter(([words]) => !said.has(signerKey(words)))), ...now };
}

/** The accounts a list has for these words; undefined: it says nothing of them */
export function accountsFor(list: Signers | undefined, words: string): string[] | undefined {
  const key = signerKey(words);
  const own = Object.entries(list ?? {}).filter(([w]) => w !== ANYTHING_ELSE && signerKey(w) === key);
  return own.length ? own.at(-1)![1] : list?.[ANYTHING_ELSE];
}
