// Who made a plugin (docs/plugins.md#signing-one). `silo plugin sign` writes a file beside its others: a public key and
// an Ed25519 signature over the hash of the rest, names and all. That says that one who has the key made these files,
// not who that is: a marketplace names its keys, and an organisation those it takes (workspace/plugin-keys.ts).

import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRecord, readJson, safeGit, tilde } from '../platform';
import { policy } from '../config';
import { PluginError, type PluginRecord, type PluginRecords, publicKey, signedBy } from '../workspace';
import { copyPlugin, SIGNATURE } from './fetch';
import { plain } from './plain';

/** What is signed. The first line keeps a signature that the key gave to anything else from counting here */
const statement = (hash: string): Buffer => Buffer.from(`silo plugin 1\n${hash}\n`);

const textOf = (key: KeyObject): string => key.export({ type: 'spki', format: 'der' }).toString('base64');

/** The key that signed the files of `root`, whose hash is `hash`; what is wrong when it did not; {} for one that is not signed */
export function signerOf(root: string, hash: string): { key?: string; problem?: string } {
  const file = path.join(root, SIGNATURE);
  if (!fs.existsSync(file)) return {};
  const no = (why: string) => ({ problem: `${SIGNATURE}: ${why}. The plugin counts as not signed` });
  let s: unknown;
  try {
    s = readJson(file);
  } catch {
    return no('not valid JSON');
  }
  const key = isRecord(s) ? publicKey(s.key) : null;
  if (!key || !isRecord(s) || typeof s.signature !== 'string') return no('it has no Ed25519 key and signature');
  const fits = verify(null, statement(hash), createPublicKey({ key: Buffer.from(key, 'base64'), type: 'spki', format: 'der' }), Buffer.from(s.signature, 'base64'));
  return fits ? { key } : no('the signature does not fit the files, which were changed after it was made: whoever has the key has to sign it again');
}

function privateKey(file: string, make: boolean): KeyObject {
  if (make) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    try {
      fs.writeFileSync(file, pem, { mode: 0o600, flag: 'wx' });
    } catch (err) {
      throw (err as NodeJS.ErrnoException).code === 'EEXIST' ? new PluginError(`${tilde(file)} is there already. Leave out --new-key to sign with it.`) : err;
    }
  }
  if (!fs.existsSync(file)) throw new PluginError(`There is no key at ${tilde(file)}. Add --new-key to make one there.`);
  try {
    const key = createPrivateKey(fs.readFileSync(file));
    if (key.asymmetricKeyType === 'ed25519') return key;
  } catch {
    /* said below */
  }
  throw new PluginError(`${tilde(file)} is not an Ed25519 private key in a PEM file without a password.`);
}

/**
 * Why a copy (`what`) does not take the place of the signed one that is there: whoever can write to its repository is not
 * who has the key. An organisation's word that a key is one of its own is enough. `required`: it requires this plugin.
 */
export function otherKey(old: Pick<PluginRecord, 'signed'>, now: Pick<PluginRecord, 'signed'>, what: string, required: boolean): string {
  if (!old.signed || old.signed.key === now.signed?.key || signedBy(now, policy.current()?.signers ?? {})) return '';
  const no = `${what} is not signed with the key of the version you have${old.signed.by ? ` (${plain(old.signed.by)})` : ''}, so it does not take its place.`;
  if (!required) return `${no} If its makers say that they have another key now, remove it and install it again.`;
  return `${no} Your organisation requires this plugin, so you cannot remove it. ${now.signed ? 'Whoever writes its managed settings names the new key there, under "plugins.keys".' : 'Its makers sign this version, or whoever writes the managed settings, "ref", names a signed one.'}`;
}

/** "called back on 2026-12-01", "called back" */
const calledBack = (since: string): string => `called back${since ? ` on ${since}` : ''}`;

/** Why a plugin signed with a key that its marketplace called back does not go in */
export const withdrawnWhy = (name: string, since: string): string => `${name} is signed with a key that its marketplace ${calledBack(since)}, so it is not installed.`;

/** … and what an installed one says */
export const withdrawnText = (since: string): string => `The key that signed it was ${calledBack(since)}. Somebody else may have it: remove the plugin, and install it again once there is a version with another key.`;

/** The records of a marketplace's plugins, held against the keys it calls back now; null when none of them changes */
export function markWithdrawn(records: PluginRecords, market: string, withdrawn: Record<string, string>): PluginRecords | null {
  let changed = false;
  const mark = <R extends Pick<PluginRecord, 'signed'>>(r: R): R => {
    const since = r.signed && withdrawn[r.signed.key];
    if (!r.signed || since === r.signed.withdrawn) return r;
    changed = true;
    const { withdrawn: _was, ...signed } = r.signed;
    return { ...r, signed: { ...signed, ...(since === undefined ? {} : { withdrawn: since }) } };
  };
  const next = Object.fromEntries(Object.entries(records).map(([name, r]) => [name, r.source === market && r.pick ? { ...mark(r), ...(r.before ? { before: mark(r.before) } : {}) } : r]));
  return changed ? next : null;
}

/** Files in the folder that Git leaves out: they would be signed for, and nobody who installs it from there gets them */
async function leftOut(root: string): Promise<string[]> {
  const out = await safeGit(['status', '--porcelain', '-z', '--ignored', '--', '.'], root).catch(() => ''); // ('' too where there is no repository)
  return out.split('\0').filter((l) => l.startsWith('!! ') && !/(^|\/)\.DS_Store$/.test(l)).map((l) => l.slice(3));
}

/** Signs the plugin in `root` with the key in `file`; gives the public key */
export async function signPlugin(root: string, file: string, o: { newKey?: boolean } = {}): Promise<{ key: string; file: string }> {
  const home = fs.realpathSync(root);
  const at = path.resolve(file);
  if (`${at}${path.sep}`.startsWith(home + path.sep) || at.startsWith(path.resolve(root) + path.sep)) throw new PluginError('Keep the key outside the plugin\'s folder: what is in there goes to everyone who installs it.');
  const ignored = await leftOut(home);
  if (ignored.length) throw new PluginError(`Git leaves out ${ignored.slice(0, 3).join(', ')}${ignored.length > 3 ? ` and ${ignored.length - 3} more` : ''}, so those who install it would get other files than the signed ones. Take them out, or sign a fresh clone.`);
  const copy = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'silo-sign-'));
  try {
    const { signable, left } = await copyPlugin(home, copy, home);
    if (left.length) throw new PluginError(`Links that lead out of it cannot be signed for: ${left.slice(0, 3).join(', ')}.`);
    const secret = privateKey(at, o.newKey === true);
    const key = textOf(createPublicKey(secret));
    fs.writeFileSync(path.join(home, SIGNATURE), `${JSON.stringify({ key, signature: sign(null, statement(signable), secret).toString('base64') }, null, 2)}\n`);
    return { key, file: path.join(home, SIGNATURE) };
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
