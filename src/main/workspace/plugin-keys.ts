// Who signed a plugin, as far as a key says it (docs/plugins.md#signing-one). A key is a public Ed25519 one, as base64;
// whose it is, is said by whoever names it: a marketplace for its own list, an organisation in its managed settings.
// Signing and checking the files is plugins/signature.ts.

import { createPublicKey } from 'node:crypto';

/** Keys under the names somebody gives them: a name may have several, as one takes the place of another */
export type Signers = Readonly<Record<string, readonly string[]>>;

/** A public key as it is written in a file, or null for what is none */
export function publicKey(text: unknown): string | null {
  if (typeof text !== 'string' || text.length > 200) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(text, 'base64'), type: 'spki', format: 'der' });
    return key.asymmetricKeyType === 'ed25519' ? key.export({ type: 'spki', format: 'der' }).toString('base64') : null;
  } catch {
    return null;
  }
}

/** The name under which these keys have the one a plugin was signed with; null for none of them, or when nobody signed it */
export function signedBy(r: { signed?: { key: string } }, signers: Signers): string | null {
  const key = r.signed?.key;
  return key === undefined ? null : (Object.entries(signers).find(([, keys]) => keys.includes(key))?.[0] ?? null);
}
