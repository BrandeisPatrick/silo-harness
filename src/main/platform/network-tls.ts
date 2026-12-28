// Whose certificates the app believes: the public authorities it comes with, the user's file (network.caFile, or
// NODE_EXTRA_CA_CERTS), and those this machine's system trusts, as its browsers do. The last are read only when a
// certificate asks for them: on a Mac that takes a moment. And the client certificate a server may ask for.

import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { filePath, networkSettings } from './network';
import { type TlsFacts, shownName, UNKNOWN_ISSUER } from './network-words';
import { configDir } from './paths';

interface Read {
  text: string;
  problem?: string;
}

const read = new Map<string, { stamp: string; got: Read }>();

/** Changes when a file does ('' while there is none) */
function stampOf(file: string): string {
  const st = file ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
  return st ? `${st.size}:${st.mtimeMs}:${st.ino}` : '';
}

/** A file's text, read again only when it changed; `check` says what is wrong with it */
function fileText(file: string, check: (raw: Buffer) => Read): Read {
  const stamp = stampOf(file);
  const known = read.get(file);
  if (known && known.stamp === stamp && stamp) return known.got;
  let got: Read;
  try {
    got = check(fs.readFileSync(file));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    got = { text: '', problem: code === 'ENOENT' ? `there is no file ${file}` : `${file} could not be read (${code ?? (err as Error).message})` };
  }
  read.set(file, { stamp, got });
  return got;
}

const CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** The certificates of a file, as PEM: text with one or more of them, or a single one in binary form (.cer, .der) */
function certificates(raw: Buffer, file: string): Read {
  const found = raw.toString('latin1').match(CERTIFICATE) ?? [];
  try {
    if (!found.length) return { text: new X509Certificate(raw).toString() };
    for (const pem of found) new X509Certificate(pem);
    return { text: found.join('\n') };
  } catch {
    return { text: '', problem: `${file} holds no certificate that can be read (a PEM file is expected)` };
  }
}

export interface ExtraCa {
  path: string;
  /** The setting or the variable that names it */
  from: string;
  certs: string[];
  problem?: string;
}

/** The authorities the user added, or null when none are named */
export function extraCa(): ExtraCa | null {
  const own = filePath(networkSettings().caFile);
  const file = own || filePath(process.env.NODE_EXTRA_CA_CERTS);
  if (!file) return null;
  const got = fileText(file, (raw) => certificates(raw, file));
  return { path: file, from: own ? 'network.caFile' : 'NODE_EXTRA_CA_CERTS', certs: got.text.match(CERTIFICATE) ?? [], ...(got.problem ? { problem: got.problem } : {}) };
}

export interface ClientCert {
  path: string;
  keyPath: string;
  cert: string;
  key: string;
  problem?: string;
}

/** The client certificate, or null when none is set. One that cannot be used is left out, and said when a server asks for it. */
export function clientCert(): ClientCert | null {
  const file = filePath(networkSettings().clientCert);
  if (!file) return null;
  const keyPath = filePath(networkSettings().clientKey) || file;
  const plain = (raw: Buffer): Read => ({ text: raw.toString('utf8') });
  const cert = fileText(file, plain);
  const key = keyPath === file ? cert : fileText(keyPath, plain);
  let problem = cert.problem ?? key.problem;
  if (!problem && /ENCRYPTED/.test(key.text)) problem = `the key in ${keyPath} has a password, which Silo cannot ask for`;
  if (!problem) {
    try {
      tls.createSecureContext({ cert: cert.text, key: key.text });
    } catch (err) {
      problem = /mismatch/i.test(String((err as Error).message)) ? `the key in ${keyPath} does not belong to ${file}` : `${file} and its key could not be read (PEM files are expected)`;
    }
  }
  return { path: file, keyPath, cert: cert.text, key: key.text, ...(problem ? { problem } : {}) };
}

/** Changes with everything a secure connection depends on */
export function tlsStamp(): string {
  const n = networkSettings();
  return [n.caFile, process.env.NODE_EXTRA_CA_CERTS, n.clientCert, n.clientKey].map((f) => `${filePath(f)}|${stampOf(filePath(f))}`).join('\n');
}

const storeOf = (which: 'default' | 'bundled' | 'system'): string[] => {
  try {
    return tls.getCACertificates(which);
  } catch {
    return which === 'system' ? [] : [...tls.rootCertificates];
  }
};

let contexts: { stamp: string; known?: tls.SecureContext; system?: tls.SecureContext } = { stamp: '' };
/** A certificate needed the system's authorities once: they are part of every context from then on */
let needSystem = false;

function context(system: boolean): tls.SecureContext {
  const stamp = tlsStamp();
  if (contexts.stamp !== stamp) contexts = { stamp };
  const made = contexts[system ? 'system' : 'known'];
  if (made) return made;
  const mine = clientCert();
  return (contexts[system ? 'system' : 'known'] = tls.createSecureContext({
    ca: [...storeOf('default'), ...(extraCa()?.certs ?? []), ...(system ? storeOf('system') : [])],
    ...(mine && !mine.problem ? { cert: mine.cert, key: mine.key } : {}),
  }));
}

/**
 * Runs a secure connection with the authorities known so far, and once more with the system's when a certificate is
 * signed by one that is not among them.
 */
export async function withAuthorities<T>(connect: (ctx: tls.SecureContext) => Promise<T>): Promise<T> {
  const first = needSystem;
  try {
    return await connect(context(first));
  } catch (err) {
    if (first || !UNKNOWN_ISSUER.has(String((err as { code?: string }).code ?? ''))) throw err;
    const got = await connect(context(true));
    needSystem = true;
    return got;
  }
}

/** The settings' part of what the words about a failed secure connection need */
export function tlsFacts(): TlsFacts {
  const ca = extraCa();
  const mine = clientCert();
  return {
    ...(ca ? { caFile: { path: ca.path, from: ca.from, ...(ca.problem ? { problem: ca.problem } : {}) } } : {}),
    ...(mine ? { clientCert: { path: mine.path, ...(mine.problem ? { problem: mine.problem } : {}) } } : {}),
  };
}

// ---------- Reading the certificate a server shows ----------

export interface SeenCertificate {
  /** The authority that signed it */
  issuer: string;
  names: string;
  validTo: string;
  /** Its chain ends at one of the public authorities the app comes with */
  isPublic: boolean;
}

let publicRoots: Set<string> | null = null;
const isPublicRoot = (fingerprint: string): boolean => {
  publicRoots ??= new Set(storeOf('bundled').map((pem) => new X509Certificate(pem).fingerprint256));
  return publicRoots.has(fingerprint);
};

/** What the certificate of an open connection says, verified or not */
export function seenCertificate(socket: tls.TLSSocket): SeenCertificate | null {
  const leaf = socket.getPeerCertificate(true);
  if (!leaf?.raw) return null;
  let top: tls.DetailedPeerCertificate = leaf;
  for (let i = 0; i < 10 && top.issuerCertificate && top.issuerCertificate.fingerprint256 !== top.fingerprint256; i++) top = top.issuerCertificate;
  // A chain may stop below its root; the root is then known by its key and name
  const isPublic = isPublicRoot(top.fingerprint256) || (top.issuerCertificate === undefined && signedByPublic(top));
  return { issuer: shownName(top === leaf ? leaf.issuer : top.subject) || shownName(leaf.issuer), names: String(leaf.subjectaltname ?? '').replace(/DNS:|IP Address:/g, ''), validTo: String(leaf.valid_to ?? ''), isPublic };
}

function signedByPublic(cert: tls.PeerCertificate): boolean {
  try {
    const x = new X509Certificate(cert.raw);
    return storeOf('bundled').some((pem) => {
      const root = new X509Certificate(pem);
      return x.checkIssued(root) && x.verify(root.publicKey);
    });
  } catch {
    return false;
  }
}

// ---------- One file with everything trusted, for Git ----------

/** Git takes one file in place of its own list: the public authorities, the system's and the user's. Kept in the app's own folder, where nobody else can write it. */
export function bundleFile(): string | null {
  const extra = extraCa();
  if (!extra?.certs.length) return null;
  const stamp = tlsStamp();
  if (bundle?.stamp !== stamp || !fs.existsSync(bundle.file)) bundle = { stamp, file: writeBundle(extra) };
  return bundle.file;
}

let bundle: { stamp: string; file: string } | null = null;

function writeBundle(extra: ExtraCa): string {
  const file = path.join(configDir(), 'network', 'authorities.pem');
  const text = `${[...new Set([...storeOf('bundled'), ...storeOf('system'), ...extra.certs].map((c) => c.trim()))].join('\n')}\n`;
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return file;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.${process.pid}`, text, { mode: 0o600 });
    fs.renameSync(`${file}.${process.pid}`, file);
    return file;
  } catch {
    return extra.path;
  }
}
