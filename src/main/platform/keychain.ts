// Keys in the macOS Keychain. Where a settings file would hold the key it then says "keychain:<name>", and the key is
// read from the Keychain when it is needed: it is in no file, and so in no backup, synced folder or listing of one.
//
// Through Apple's own `security` command, not the Keychain's API: the app is signed ad hoc, so macOS would take each
// update for another program and ask again. What `security` stored it hands back to `security`, for the app and the silo
// command alike. That also means any program running as you can ask for it, as it could read a file of yours. The key
// goes to `security` on standard input, never in its arguments, which every process can see.

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { configDirOverride, envVar, spaceName } from './paths';

/** The name the items are under. A space's say its name, so it has keys of its own */
const service = (space: string | null = spaceName()): string => (space ? `Silo Harness (${space})` : 'Silo Harness');
const REF = /^keychain:([\w.-]{1,200})$/;
/** `security -i` reads a line of at most 4096 bytes, and the key is in it as hex */
const MAX_SECRET = 1800;
/** A key it did not give out is asked for again after this long: the Keychain may have been unlocked */
const RETRY_MS = 10_000;
/** Long enough to answer when macOS asks to unlock the Keychain */
const TIMEOUT_MS = 30_000;
/** What `security` exits with when there is no such item */
const NOT_FOUND = 44;

type Found = { value: string } | { problem: 'gone' | 'refused'; at: number };
const found = new Map<string, Found>();

const tool = (): string => envVar('KEYCHAIN_TOOL') || '/usr/bin/security';
const findArgs = (name: string): string[] => ['find-generic-password', '-s', service(), '-a', name, '-w'];
/** How a key that is not plain ASCII is written: `security -w` prints such a value as hex, and nothing says that it did */
const ENCODED = 'hex:';
const encoded = (key: string): string => (/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(key) && !key.startsWith(ENCODED) ? key : ENCODED + Buffer.from(key, 'utf8').toString('hex'));
const decoded = (printed: string): string => {
  const line = printed.trim();
  return line.startsWith(ENCODED) ? Buffer.from(line.slice(ENCODED.length), 'hex').toString('utf8') : line;
};
const failure = (err: unknown): Found => ({ problem: ((err as { status?: number }).status ?? (err as { code?: number }).code) === NOT_FOUND ? 'gone' : 'refused', at: Date.now() });

/** The name in "keychain:<name>", else null */
export const keychainName = (v: unknown): string | null => (typeof v === 'string' ? (REF.exec(v)?.[1] ?? null) : null);

/**
 * Whether a key can be put there: on a Mac, for the app's own folders. A copy with folders of its own (the tests, a CI
 * job) leaves your Keychain alone and keeps its keys in its files. A space is in the app's own folders, and no variable
 * moves its data.
 */
export function keychainOn(space: string | null = spaceName()): boolean {
  if (envVar('KEYCHAIN_TOOL')) return true;
  return process.platform === 'darwin' && !configDirOverride() && (!!space || !envVar('USER_DATA')) && fs.existsSync(tool());
}

function read(name: string): Found {
  const known = found.get(name);
  if (known && ('value' in known || Date.now() - known.at < RETRY_MS)) return known;
  let now: Found;
  try {
    now = { value: decoded(execFileSync(tool(), findArgs(name), { encoding: 'utf8', timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] })) };
  } catch (err) {
    now = failure(err);
  }
  found.set(name, now);
  return now;
}

/** What a key's field holds: the key itself, or the one the Keychain has under the name in it ('' when it gives none) */
export function secretValue(v: string | undefined): string {
  const name = keychainName(v);
  if (!name) return v ?? '';
  const f = read(name);
  return 'value' in f ? f.value : '';
}

/** Why secretValue has no key for a "keychain:<name>", in plain words; null when it has */
export function keychainProblem(v: string | undefined): string | null {
  const name = keychainName(v);
  const f = name ? read(name) : null;
  if (!f || 'value' in f) return null;
  return f.problem === 'gone' ? `"${name}" is not in this Mac's Keychain (any more)` : `macOS did not give out "${name}" from your Keychain (is it locked?)`;
}

/** Writes one item, over one of the same name; whether it worked shows only when it is read back. */
function write(name: string, key: string): void {
  const line = `add-generic-password -U -s "${service()}" -a "${name}" -l "${service()}: ${name}" -X "${Buffer.from(encoded(key), 'utf8').toString('hex')}"\n`;
  try {
    execFileSync(tool(), ['-i'], { input: line, timeout: TIMEOUT_MS, stdio: ['pipe', 'ignore', 'ignore'] });
  } catch {
    /* read back by the caller */
  }
  found.delete(name);
}

/**
 * Puts `value` in the Keychain and returns what a settings file holds for it, or `value` itself when that did not work.
 * Then nothing of it stays there: what had the name before is put back, or the item is removed.
 */
export function keepSecret(name: string, value: string): string {
  const ref = `keychain:${name}`;
  if (!keychainOn() || !keychainName(ref) || !value || encoded(value).length > MAX_SECRET) return value;
  found.delete(name);
  const before = read(name);
  write(name, value);
  const f = read(name);
  if ('value' in f && f.value === value) {
    if (!('value' in before) || before.value !== value) keyChanged(name, 'saved');
    return ref;
  }
  if ('value' in before) write(name, before.value);
  else if (before.problem === 'gone') remove(name);
  found.delete(name);
  console.warn(`[keychain] "${name}" could not be stored; the key stays in the settings file`);
  return value;
}

/** Takes the key a field names out of the Keychain; anything else in the field is left to its file */
export function dropSecret(v: unknown): void {
  const name = keychainName(v);
  if (name && remove(name)) keyChanged(name, 'removed');
}

function remove(name: string): boolean {
  found.delete(name);
  try {
    execFileSync(tool(), ['delete-generic-password', '-s', service(), '-a', name], { timeout: TIMEOUT_MS, stdio: 'ignore' });
    return true;
  } catch {
    return false; // not there
  }
}

/** More than a space can have: an end for a tool that says "removed" for ever */
const MAX_ITEMS = 1000;

/** Takes every key of a space out of the Keychain, those no file names any more too. How many there were, and whether that was all of them. */
export function dropSpaceKeys(space: string): { removed: number; all: boolean } {
  if (!keychainOn(space)) return { removed: 0, all: true };
  for (let removed = 0; removed < MAX_ITEMS; removed++) {
    try {
      execFileSync(tool(), ['delete-generic-password', '-s', service(space)], { timeout: TIMEOUT_MS, stdio: 'ignore' });
    } catch (err) {
      return { removed, all: (err as { status?: number }).status === NOT_FOUND };
    }
  }
  return { removed: MAX_ITEMS, all: false };
}

type KeyChange = 'saved' | 'removed';
const listeners = new Set<(name: string, change: KeyChange) => void>();

/** Told of each key this process puts away or takes out, by its name and never what it is (the audit log) */
export function onKeyChange(cb: (name: string, change: KeyChange) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** A key was put away or taken out: here, or where another sign-in is kept */
export const keyChanged = (name: string, change: KeyChange): void => listeners.forEach((cb) => cb(name, change));

/** Reads these fields' keys ahead, beside the app's start, so the first use does not wait for them */
export function primeKeychain(fields: readonly unknown[]): void {
  for (const name of new Set(fields.map(keychainName))) {
    if (!name || found.has(name)) continue;
    execFile(tool(), findArgs(name), { timeout: TIMEOUT_MS }, (err, stdout) => {
      if (!found.has(name)) found.set(name, err ? failure(err) : { value: decoded(String(stdout)) });
    });
  }
}

/** Reads every key again when it is next needed: another program (the silo command) may have changed one */
export function forgetKeychain(): void {
  found.clear();
}
