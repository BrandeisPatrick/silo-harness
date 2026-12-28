// "Continue with ChatGPT": the accounts whose ChatGPT plan pays for model calls (provider type chatgpt). OpenAI's flow
// for open-source apps (developers.openai.com/siwc/token-sharing-open-source): the first sign-in registers this app for
// the account in the user's browser, which comes back with a client id of its own; later ones use that id again.
//
//   sign in     system browser, PKCE, a callback on 127.0.0.1; the ID token's signature, issuer, audience, expiry and
//               nonce are checked before anything is kept
//   access      a token for an hour, renewed five minutes before it ends, one renewal at a time across the app and
//               `silo run` (the renewal token changes each time, so two at once would lose the session)
//   sign out    the session is ended at OpenAI, then the tokens go; the registration stays for the next sign-in
//
// Kept in chatgpt.json in the app's data folder, mode 0600 (no keychain: see mcp-auth.ts). The tokens go to the
// addresses below and nowhere else: no setting, and so no project's file, can name another.

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ChatGptAccounts } from '../../shared/types';
import { isRecord, netFetch, remember, SignInRefused, startCallbackListener, writeJsonAtomic } from '../platform';
import { retryTiming } from './retry';

const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const DISCOVERY = `${ISSUER}/.well-known/openid-configuration`;
export const CHATGPT_API = 'https://api.openai.com/v1';
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

const APP_NAME = 'Silo Harness';
/** The client id of a first sign-in; the callback brings the one to keep */
const NEW_CLIENT = 'dynamic_agent_client';
const CALLBACK_PATH = '/auth/callback';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
/** Without this one the account signed in but did not allow its plan to be used */
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
/** A token this close to its end is renewed first */
const RENEW_MS = 5 * 60_000;
const REQUEST_MS = 30_000;
const REVOKE_MS = 5000;
/** Answers to a renewal that say the session is over; anything else may pass */
const SESSION_OVER = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);

export interface ChatGptModel {
  id: string;
  name: string;
  contextWindow?: number;
}

/** One registration: a ChatGPT account (and workspace) that allowed this app. Without tokens it is signed out. */
interface Account {
  clientId: string;
  subject: string;
  email: string;
  scopes: string[];
  idToken?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  /** The session ended by itself (or in ChatGPT's settings), not by Sign out here */
  ended?: true;
  models?: ChatGptModel[];
}

interface Store {
  version: 1;
  /** This computer, as OpenAI tells installations apart: random, made once */
  hostId: string;
  active?: string;
  /** "You're using your ChatGPT plan" was shown */
  welcomed?: true;
  accounts: Account[];
}

/** The user has to act before a request can be made; `message` says how. */
export class ChatGptSignInNeeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatGptSignInNeeded';
  }
}

// ---------- The store ----------

let file = '';
let cached: { stamp: string; store: Store } | null = null;

/** Where the accounts are kept: set at launch by the app and by `silo run`. */
export function useChatGptFile(path: string): void {
  file = path;
  cached = null;
}

function read(): Store {
  const empty = (): Store => ({ version: 1, hostId: `urn:uuid:${crypto.randomUUID()}`, accounts: [] });
  let stamp: string;
  try {
    const st = fs.statSync(file);
    stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
  } catch {
    return empty();
  }
  // (the app and `silo run` both write it, so a copy in memory holds only while the file is the same)
  if (cached?.stamp === stamp) return structuredClone(cached.store);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Store;
    if (!isRecord(raw) || typeof raw.hostId !== 'string' || !Array.isArray(raw.accounts)) return empty();
    const store: Store = { ...raw, accounts: raw.accounts.filter((a) => isRecord(a) && typeof a.clientId === 'string' && typeof a.subject === 'string') };
    for (const a of store.accounts) for (const t of [a.accessToken, a.refreshToken, a.idToken]) remember(t);
    cached = { stamp, store };
    return structuredClone(store);
  } catch {
    return empty();
  }
}

/** Reads the file, lets `change` change it, writes it back whole. */
function change(fn: (s: Store) => void): void {
  const s = read();
  fn(s);
  for (const a of s.accounts) for (const t of [a.accessToken, a.refreshToken, a.idToken]) remember(t);
  writeJsonAtomic(file, s, { mode: 0o600, space: 2 });
  cached = null;
}

const activeOf = (s: Store): Account | undefined => s.accounts.find((a) => a.clientId === s.active);
const usable = (a: Account | undefined): boolean => Boolean(a?.refreshToken && a.scopes.includes(PLAN_SCOPE));

/** The accounts as the window shows them. Two with one email (a personal and a workspace one) are numbered apart. */
export function chatGptAccounts(): ChatGptAccounts {
  const s = read();
  const seen = new Map<string, number>();
  const accounts = s.accounts.map((a) => {
    const n = (seen.get(a.email) ?? 0) + 1;
    seen.set(a.email, n);
    return { id: a.clientId, label: `${a.email || 'ChatGPT account'}${n > 1 ? ` (${n})` : ''}`, signedIn: Boolean(a.refreshToken) };
  });
  const now = activeOf(s);
  const state = usable(now) ? 'ready' : now?.refreshToken ? 'not-allowed' : now?.ended ? 'ended' : 'signed-out';
  return { accounts, ...(now ? { active: now.clientId } : {}), state };
}

/** Why the active account cannot be used, or undefined. */
export function chatGptProblem(): string | undefined {
  const { state } = chatGptAccounts();
  if (state === 'ready') return undefined;
  if (state === 'not-allowed') return 'Your ChatGPT account is signed in, but Silo may not use its plan. Allow it in Settings → Models.';
  return state === 'ended' ? 'Your ChatGPT sign-in has ended. Sign in again in Settings → Models.' : 'Sign in with ChatGPT in Settings → Models.';
}

/** What OpenAI said about a model of the active account the last time it listed them. */
export function chatGptModel(id: string): ChatGptModel | undefined {
  return activeOf(read())?.models?.find((m) => m.id === id);
}

export const chatGptModelNames = (): Record<string, string> => Object.fromEntries((activeOf(read())?.models ?? []).filter((m) => m.name !== m.id).map((m) => [m.id, m.name]));

export function keepChatGptModels(models: ChatGptModel[]): void {
  const now = activeOf(read());
  if (!now || JSON.stringify(now.models) === JSON.stringify(models)) return;
  change((s) => {
    const a = activeOf(s);
    if (a && a.clientId === now.clientId) a.models = models;
  });
}

/** Another account that is signed in pays from now on. */
export function useChatGptAccount(id: string): void {
  if (!read().accounts.some((a) => a.clientId === id && a.refreshToken)) throw new Error('That account is not signed in.');
  change((s) => (s.active = id));
}

/** True the first time only: the window says once that the plan is in use. */
export function takeChatGptWelcome(): boolean {
  if (read().welcomed) return false;
  change((s) => (s.welcomed = true));
  return true;
}

// ---------- Requests to OpenAI's sign-in service ----------

/** An OAuth error the service answered with, by its code. */
class OAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(`OpenAI's sign-in service answered ${code || `HTTP ${status}`}.`);
  }
}

async function send(url: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  // (a redirect would take the form, and the tokens in it, somewhere else)
  const res = await netFetch(url, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(REQUEST_MS) });
  const body: unknown = await res.json().catch(() => ({}));
  const data = isRecord(body) ? body : {};
  if (res.ok) return data;
  const error = isRecord(data.error) ? data.error.code : data.error;
  throw new OAuthError(typeof error === 'string' ? error.replace(/[^\w.-]/g, '').slice(0, 60) : '', res.status);
}

const form = (fields: Record<string, string>): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(fields).toString() });

/** An address the discovery document names: OpenAI's own, over https. */
function openaiUrl(v: unknown): string {
  const u = new URL(String(v));
  if (u.protocol !== 'https:' || !/(^|\.)openai\.com$/.test(u.hostname)) throw new Error("OpenAI's sign-in service named an address that is not OpenAI's.");
  return u.href;
}

interface Claims {
  subject: string;
  email: string;
}

/** An ID token's claims, once its RS256 signature, issuer, audience, expiry and nonce hold. */
export function verifyIdToken(token: string, keys: unknown[], want: { audience: string; nonce: string; now?: number }): Claims {
  const bad = (why: string) => new Error(`Sign-in failed: OpenAI's ID token ${why}.`);
  const parts = token.split('.');
  if (parts.length !== 3) throw bad('is not a signed token');
  let head: Record<string, unknown>;
  let body: Record<string, unknown>;
  try {
    [head, body] = parts.slice(0, 2).map((p) => JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as Record<string, unknown>);
  } catch {
    throw bad('cannot be read');
  }
  const jwk = keys.find((k): k is Record<string, unknown> => isRecord(k) && k.kty === 'RSA' && (k.use === undefined || k.use === 'sig') && k.kid === head.kid);
  if (head.alg !== 'RS256' || !jwk) throw bad('is signed with a key it does not publish');
  if (!crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: jwk as never, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw bad('has a wrong signature');
  const now = (want.now ?? Date.now()) / 1000;
  const audience = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (body.iss !== ISSUER) throw bad('has another issuer');
  if (!audience.includes(want.audience) || (audience.length > 1 && body.azp !== want.audience)) throw bad('is for another app');
  if (typeof body.exp !== 'number' || body.exp < now - 60) throw bad('has expired');
  if (body.nonce !== want.nonce) throw bad('is not the answer to this sign-in');
  if (typeof body.sub !== 'string' || !body.sub) throw bad('names no account');
  return { subject: body.sub, email: typeof body.email === 'string' ? body.email : '' };
}

/** What a token answer changes in an account. */
function tokensOf(data: Record<string, unknown>): Pick<Account, 'accessToken' | 'refreshToken' | 'expiresAt'> & { scopes?: string[] } {
  if (typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') throw new Error('Sign-in failed: OpenAI sent no tokens.');
  for (const t of [data.access_token, data.refresh_token, data.id_token]) remember(t);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    ...(typeof data.scope === 'string' ? { scopes: data.scope.split(/\s+/).filter(Boolean) } : {}),
  };
}

// ---------- Signing in and out ----------

export interface ChatGptSignIn {
  /** Opens a page in the user's own browser */
  open(url: string): Promise<unknown>;
  /** Another account than the ones known here */
  another?: boolean;
  signal?: AbortSignal;
}

/**
 * The user's sign-in in their browser. A known account that is signed out, or that has not allowed its plan, goes on
 * with its registration; else the app registers anew. The account is the active one once everything held.
 */
export async function signInWithChatGpt(o: ChatGptSignIn): Promise<void> {
  if (o.signal?.aborted) throw new Error('Sign-in cancelled.');
  const before = read();
  // The host id outlives a sign-in that is given up
  if (!fs.existsSync(file)) change((s) => (s.hostId = before.hostId));
  const known = o.another ? undefined : (activeOf(before) ?? before.accounts[0]);
  const random = () => crypto.randomBytes(32).toString('base64url');
  const [state, nonce, verifier] = [random(), random(), random()];
  remember(verifier);
  const listener = await startCallbackListener({ state, path: CALLBACK_PATH });
  const cancel = () => listener.close();
  o.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const url = new URL(AUTHORIZE);
    const query: Record<string, string> = {
      client_id: known?.clientId ?? NEW_CLIENT,
      ...(known ? {} : { agent_name_hint: APP_NAME }),
      ext_agent_host_id: before.hostId,
      ...(known?.idToken ? { id_token_hint: known.idToken } : {}),
      ...(known?.email ? { login_hint: known.email } : {}),
      // Signed in, but the plan was not allowed: ask for it again
      ...(known?.refreshToken && !usable(known) ? { prompt: 'consent' } : {}),
      response_type: 'code',
      redirect_uri: listener.redirectUrl,
      scope: SCOPES,
      resource: CHATGPT_API,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    };
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    await o.open(url.href);
    const back = await listener.query;
    const issued = back.get('client_id');
    const clientId = known?.clientId ?? issued;
    if (!clientId || clientId === NEW_CLIENT || (issued && issued !== clientId)) throw new Error('Sign-in failed: OpenAI did not finish registering Silo for this account.');
    const data = await send(TOKEN, form({ grant_type: 'authorization_code', client_id: clientId, code: back.get('code')!, code_verifier: verifier, redirect_uri: listener.redirectUrl, resource: CHATGPT_API }));
    const { keys } = await send(openaiUrl((await send(DISCOVERY)).jwks_uri));
    const idToken = String(data.id_token ?? '');
    const who = verifyIdToken(idToken, Array.isArray(keys) ? keys : [], { audience: clientId, nonce });
    if (known && who.subject !== known.subject) throw new Error('Sign-in failed: the browser came back with another ChatGPT account. Use "Add another account" for that one.');
    if (o.signal?.aborted) throw new Error('Sign-in cancelled.');
    const { scopes = SCOPES.split(' '), ...tokens } = tokensOf(data);
    change((s) => {
      const old = s.accounts.find((a) => a.clientId === clientId);
      const account: Account = { ...(old?.models ? { models: old.models } : {}), clientId, ...who, scopes, idToken, ...tokens };
      s.accounts = old ? s.accounts.map((a) => (a === old ? account : a)) : [...s.accounts, account];
      s.active = clientId;
    });
  } catch (err) {
    // The app was disconnected in ChatGPT's settings, say: its registration is of no use, and the next try makes one
    if (known && (err instanceof OAuthError || err instanceof SignInRefused) && /^(invalid|unauthorized)_client$/.test(err.code)) {
      change((s) => (s.accounts = s.accounts.filter((a) => a.clientId !== known.clientId)));
      throw new Error('OpenAI no longer knows this sign-in. Press Continue with ChatGPT again to start a new one.');
    }
    if (err instanceof SignInRefused && err.code === 'access_denied') throw new Error('You did not allow Silo to use your ChatGPT plan. Nothing was changed.');
    throw err;
  } finally {
    o.signal?.removeEventListener('abort', cancel);
    listener.close();
  }
}

/**
 * Signs the active account out: OpenAI is asked to end the session, then its tokens go from this computer either way.
 * False when OpenAI could not be told.
 */
export function signOutOfChatGpt(): Promise<boolean> {
  // (after a renewal under way, which changes the token to end the session with)
  return alone(async () => {
    const now = activeOf(read());
    if (!now) return true;
    let told = !now.refreshToken;
    for (const wait of [0, 1000, 3000]) {
      if (told) break;
      try {
        if (wait) await retryTiming.sleep(wait, new AbortController().signal);
        const soon = () => ({ signal: AbortSignal.timeout(REVOKE_MS) });
        const url = openaiUrl((await send(DISCOVERY, soon())).revocation_endpoint);
        await send(url, { ...form({ token: now.refreshToken!, token_type_hint: 'refresh_token', client_id: now.clientId }), ...soon() });
        told = true;
      } catch (err) {
        if (err instanceof OAuthError && err.code) break;
      }
    }
    dropTokens(now.clientId);
    return told;
  });
}

/** The account's tokens go, its registration stays. `ended`: not the user's doing, so the window says so. */
function dropTokens(clientId: string, ended = false): void {
  change((s) => {
    const a = s.accounts.find((x) => x.clientId === clientId);
    if (!a) return;
    // (the ID token only tells the browser which account to offer: not after signing out)
    if (!ended) delete a.idToken;
    delete a.accessToken;
    delete a.refreshToken;
    delete a.expiresAt;
    if (ended) a.ended = true;
  });
}

// ---------- The token of a request ----------

/** Runs `fn` while no other process does: a file made for the time it runs, taken over when its maker is long gone. */
async function alone<T>(fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  for (const until = Date.now() + REQUEST_MS * 1.5; ; ) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx', 0o600));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (age > REQUEST_MS * 1.5) fs.rmSync(lock, { force: true });
      else if (Date.now() > until) throw new Error('Another Silo is still renewing the ChatGPT sign-in. Try again.');
      else await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

let renewing: Promise<unknown> | null = null;

export interface ChatGptToken {
  token: string;
  /** Whose it is: what a model's encrypted reasoning belongs to */
  clientId: string;
}

/**
 * The active account's access token, renewed when it is about to end. `refused`: the token a request was just turned
 * down with, which is renewed unless another one is already there.
 */
export async function chatGptToken(refused?: string): Promise<ChatGptToken> {
  for (let tries = 0; ; tries++) {
    const problem = chatGptProblem();
    if (problem) throw new ChatGptSignInNeeded(problem);
    const a = activeOf(read())!;
    if (a.accessToken && a.accessToken !== refused && (a.expiresAt ?? 0) - Date.now() > RENEW_MS) return { token: a.accessToken, clientId: a.clientId };
    if (tries > 1) throw new Error('OpenAI sent a ChatGPT token that has already ended. Check this computer’s clock.');
    renewing ??= alone(() => renew(refused)).finally(() => (renewing = null));
    await renewing;
  }
}

async function renew(refused?: string): Promise<void> {
  const a = activeOf(read());
  // Another process may have renewed it while this one waited for its turn
  if (!a?.refreshToken || (a.accessToken !== refused && (a.expiresAt ?? 0) - Date.now() > RENEW_MS)) return;
  let data: Record<string, unknown>;
  try {
    data = await send(TOKEN, form({ grant_type: 'refresh_token', client_id: a.clientId, refresh_token: a.refreshToken, resource: CHATGPT_API }));
  } catch (err) {
    // (a refusal of another kind is not a lost connection either: it says what it is)
    if (err instanceof OAuthError && err.status < 500 && err.code && !SESSION_OVER.has(err.code)) throw new ChatGptSignInNeeded(`${err.message} Sign out and in again in Settings → Models.`);
    if (!(err instanceof OAuthError) || !SESSION_OVER.has(err.code)) throw err;
    dropTokens(a.clientId, true);
    return;
  }
  const { scopes, ...tokens } = tokensOf(data);
  change((s) => {
    const now = s.accounts.find((x) => x.clientId === a.clientId);
    // Signed out meanwhile: the new tokens are not kept
    if (now?.refreshToken) Object.assign(now, tokens, scopes ? { scopes } : {});
  });
}
