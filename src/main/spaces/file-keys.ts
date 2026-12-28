// The keys that are in a space's settings files themselves, not in the Keychain: those from before they moved there, those
// of "keychain": false, and those a server's or a provider's headers and variables hold. Removing a space takes them out
// before its folder goes to the Trash (remove.ts). They are named by their field, as the Keychain names its own.

import fs from 'node:fs';
import path from 'node:path';
import { editJsonFile, isRecord, keychainName, readJson, SECRET_ENV_NAME, sweepTemps } from '../platform';

const FILES = ['settings.json', path.join('data', 'config.json')];
const KEY_FIELD = /^(apiKey|providerApiKey|virtualKey)$|_(KEY|TOKEN|SECRET|PASSWORD)$/i;
const SECRET_HEADER = /auth|key|token|secret|cookie/i;
const URL_WITH_PASSWORD = /:\/\/[^/\s:@]*:[^/\s@]+@/;

export interface FileKeys {
  /** The names of the keys they have in the Keychain */
  keychain: string[];
  /** The fields that hold a key themselves: "providers.acme.apiKey" */
  held: string[];
  /** The files that cannot be read, so nobody knows */
  unread: string[];
}

/** `held`: called with each object or list that holds a key itself, its field there, and the way to it */
function walk(v: unknown, at: string[], keychain: Set<string>, held: (holder: Record<string, unknown>, key: string, name: string) => void): void {
  if (at.length > 12 || typeof v !== 'object' || v === null) return;
  const holder = v as Record<string, unknown>;
  const [group] = at.slice(-1);
  for (const [k, x] of Object.entries(holder)) {
    const ref = keychainName(x);
    if (ref) keychain.add(ref);
    else if (typeof x !== 'string') walk(x, [...at, k], keychain, held);
    // (one that names a variable holds nothing)
    else if (x.trim() && !x.includes('${') && (KEY_FIELD.test(k) || (group === 'env' && SECRET_ENV_NAME.test(k)) || (group === 'headers' && SECRET_HEADER.test(k)) || URL_WITH_PASSWORD.test(x))) held(holder, k, [...at, k].join('.'));
  }
}

/** Those that are there. `own`: not one that a link takes from elsewhere, since only the link goes to the Trash */
function files(folder: string): { file: string; name: string; own: boolean }[] {
  return FILES.map((name) => ({ name, file: path.join(folder, name) }))
    .filter(({ file }) => fs.existsSync(file))
    .map((f) => ({ ...f, own: fs.realpathSync(f.file).startsWith(fs.realpathSync(folder) + path.sep) }));
}

function read(file: string): Record<string, unknown> | null {
  try {
    const data = readJson(file);
    return isRecord(data) ? data : null;
  } catch {
    return null;
  }
}

export function fileKeys(folder: string): FileKeys {
  const keychain = new Set<string>();
  const held = new Set<string>();
  const unread: string[] = [];
  for (const { file, name, own } of files(folder)) {
    const data = read(file);
    if (data) walk(data, [], keychain, (_holder, _key, field) => void (own && held.add(field)));
    else if (own) unread.push(name);
  }
  return { keychain: [...keychain].sort(), held: [...held].sort(), unread };
}

/** Takes the keys out of the files that can be read, which are else as they were; the files that could not be written, with why */
export function takeKeysOut(folder: string): string[] {
  return files(folder).flatMap(({ file, name, own }) => {
    if (!own) return [];
    sweepTemps(file);
    const data = read(file);
    let some = false;
    if (data) walk(data, [], new Set(), () => (some = true));
    if (!some) return [];
    try {
      // (in a list the place stays)
      editJsonFile(file, (live) => walk(live, [], new Set(), (holder, key) => void (Array.isArray(holder) ? (holder[Number(key)] = '') : delete holder[key])), { what: name, mode: 0o600 });
      return [];
    } catch (err) {
      return [`${name} (${err instanceof Error ? err.message : String(err)})`];
    }
  });
}
