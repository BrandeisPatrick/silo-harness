// The certificate the phone page is served with over HTTPS. No authority signs one for a Mac at home, so the app makes
// its own: a root the user installs on the phone once, and under it the certificate for this Mac's name and addresses.
// The root's key is thrown away as soon as it has signed that one, so nobody, the app included, can make another the
// phone would trust. Written out in DER here: Node signs but does not write certificates.

import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';

export interface Certificate {
  /** The host names and addresses it is for */
  names: string[];
  /** PEM: what the phone installs */
  root: string;
  /** PEM: this Mac's certificate and its key */
  cert: string;
  key: string;
}

/** iOS takes no certificate that is valid for longer than 825 days, whoever signed it */
const DAYS = 820;
const DAY = 86_400_000;

// ---------- DER ----------

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...p: Buffer[]) => der(0x30, ...p);
const octets = (b: Buffer) => der(0x04, b);
const TRUE = der(0x01, Buffer.from([0xff]));
/** A positive whole number from its bytes */
const int = (b: Buffer) => der(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
/** Bits, `unused` of them at the end not counted */
const bits = (b: Buffer, unused = 0) => der(0x03, Buffer.from([unused]), b);
const oid = (dotted: string): Buffer => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a * 40 + b];
  for (const n of rest) {
    const groups = [n & 0x7f];
    for (let v = n >>> 7; v; v >>>= 7) groups.unshift((v & 0x7f) | 0x80);
    out.push(...groups);
  }
  return der(0x06, Buffer.from(out));
};
/** A date as UTCTime, which holds until 2049 */
const time = (t: number) => der(0x17, Buffer.from(new Date(t).toISOString().replace(/^\d\d|[-:T]|\.\d+/g, ''), 'ascii'));
const name = (common: string) => seq(der(0x31, seq(oid('2.5.4.3'), der(0x0c, Buffer.from(common, 'utf8')))));
const extension = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [TRUE] : []), octets(value));

const ECDSA_SHA256 = seq(oid('1.2.840.10045.4.3.2'));

const keyId = (spki: Buffer) => createHash('sha1').update(spki.subarray(-65)).digest();

function build(o: { serial: Buffer; issuer: string; subject: string; from: number; to: number; key: KeyObject; signer: KeyObject; extensions: Buffer[] }): Buffer {
  const spki = o.key.export({ type: 'spki', format: 'der' });
  const tbs = seq(der(0xa0, int(Buffer.from([2]))), int(o.serial), ECDSA_SHA256, name(o.issuer), seq(time(o.from), time(o.to)), name(o.subject), spki, der(0xa3, seq(...o.extensions)));
  return seq(tbs, ECDSA_SHA256, bits(sign('sha256', tbs, o.signer)));
}

const pem = (b: Buffer) => `-----BEGIN CERTIFICATE-----\n${b.toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n`;
const altName = (n: string) => (net.isIPv4(n) ? der(0x87, Buffer.from(n.split('.').map(Number))) : der(0x82, Buffer.from(n, 'ascii')));

/** A root and, signed by it, a certificate for `names`. `label` is what the phone shows in its list. */
export function makeCertificate(names: string[], label: string, now: number = Date.now()): Certificate {
  const root = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const own = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const rootId = keyId(root.publicKey.export({ type: 'spki', format: 'der' }));
  const ownId = keyId(own.publicKey.export({ type: 'spki', format: 'der' }));
  // (a day back: a phone's clock may be a little behind)
  const span = { from: now - DAY, to: now + (DAYS - 1) * DAY };
  const serial = () => Buffer.concat([Buffer.from([0x01]), randomBytes(15)]);
  const rootDer = build({
    ...span, serial: serial(), issuer: label, subject: label, key: root.publicKey, signer: root.privateKey,
    // An authority, for one level below it; may sign certificates
    extensions: [extension('2.5.29.19', true, seq(TRUE, int(Buffer.from([0])))), extension('2.5.29.15', true, bits(Buffer.from([0x04]), 2)), extension('2.5.29.14', false, octets(rootId))],
  });
  const certDer = build({
    ...span, serial: serial(), issuer: label, subject: names[0], key: own.publicKey, signer: root.privateKey,
    // No authority; signs its own connections, as a web server, under these names
    extensions: [
      extension('2.5.29.19', true, seq()),
      extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)),
      extension('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1'))),
      extension('2.5.29.17', false, seq(...names.map(altName))),
      extension('2.5.29.14', false, octets(ownId)),
      extension('2.5.29.35', false, seq(der(0x80, rootId))),
    ],
  });
  return { names, root: pem(rootDer), cert: pem(certDer), key: String(own.privateKey.export({ type: 'pkcs8', format: 'pem' })) };
}

/** When a stored certificate ends, or null when it cannot be used: damaged, not of this key, not under this root, or over */
export function validUntil(c: Certificate, now: number = Date.now()): number | null {
  try {
    const cert = new X509Certificate(c.cert);
    const to = Date.parse(cert.validTo);
    const same = cert.publicKey.equals(createPublicKey(c.key));
    return same && cert.verify(new X509Certificate(c.root).publicKey) && to > now ? to : null;
  } catch {
    return null;
  }
}

/** This Mac's name on the local network (`studio.local`), which stays when its address changes; null when it has none. */
export function localName(): string | null {
  let n = os.hostname();
  if (process.platform === 'darwin') {
    try {
      n = `${execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()}.local`;
    } catch {
      /* os.hostname() is that name on most Macs */
    }
  }
  n = n.toLowerCase();
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(n) ? n : null;
}
