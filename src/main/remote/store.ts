// What the remote server keeps between launches: the access token, the port it picked and its certificate. They live in
// <userData>/remote.json (mode 0600) so links handed out keep working across restarts until the owner asks for a
// new one. Kept out of config.json on purpose: the token is a secret, and config.json is read by many features.

import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { Certificate } from './certificate';
import { isRecord, readJson, writeJsonAtomic } from '../platform';

export interface RemoteState {
  /** 32 random bytes, hex */
  token: string;
  /** The port picked when the config says 0 (any free one); null until the server first listened */
  port: number | null;
  /** Links with this token have gone over the network in plain HTTP, where anyone on it could read them */
  plain: boolean;
  /** Made when HTTPS is first turned on, and kept: the phone trusts this one */
  certificate?: Certificate;
}

const TOKEN_RE = /^[0-9a-f]{64}$/;

export function newToken(): string {
  return randomBytes(32).toString('hex');
}

export function statePath(userData: string): string {
  return path.join(userData, 'remote.json');
}

/** The stored state, or a fresh token when the file is missing or damaged (the old links are then dead anyway). */
export function loadState(userData: string): RemoteState {
  try {
    const raw = readJson(statePath(userData)) as Partial<RemoteState>;
    const token = typeof raw.token === 'string' && TOKEN_RE.test(raw.token) ? raw.token : null;
    const port = Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536 ? (raw.port as number) : null;
    const c = raw.certificate as unknown;
    const certificate = isRecord(c) && Array.isArray(c.names) && c.names.every((n) => typeof n === 'string') && [c.root, c.cert, c.key].every((p) => typeof p === 'string') ? (c as unknown as Certificate) : undefined;
    // (a file from before HTTPS does not say: its links were plain)
    if (token) return { token, port, plain: raw.plain !== false, ...(certificate ? { certificate } : {}) };
  } catch {
    /* missing or unreadable: start over */
  }
  const fresh = { token: newToken(), port: null, plain: false };
  saveState(userData, fresh);
  return fresh;
}

/** Writes through a temp file created 0600, so the token is never readable by other users, not even for a moment. */
export function saveState(userData: string, state: RemoteState): void {
  writeJsonAtomic(statePath(userData), state, { mode: 0o600, space: 2 });
}
