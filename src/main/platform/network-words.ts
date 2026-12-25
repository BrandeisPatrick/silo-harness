// What went wrong on the way to a host, in words that name the way out: the proxy in between, the certificate nobody
// here knows, the client certificate a server asks for, a host that is not there.

import tls from 'node:tls';

/** "this Mac" there, "this machine" elsewhere (`silo run` in CI) */
export const HERE = process.platform === 'darwin' ? 'this Mac' : 'this machine';

/** A connection that failed for a reason worth a sentence of its own. `final`: another try would end the same way. */
export class NetworkError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly final: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'NetworkError';
  }
}

/** Where a way to a host was read, as the user knows it */
export type ProxyFrom = 'settings' | 'environment' | 'system';

const PROXY_PLACE: Record<ProxyFrom, string> = {
  settings: 'network.proxy in settings.json',
  environment: 'HTTPS_PROXY in the environment',
  system: 'the proxy in System Settings → Network, or set network.proxy in settings.json',
};

/** The proxy's address as it may be shown: never its user name or password */
export const proxyName = (proxy: URL): string => (proxy.protocol === 'https:' ? `https://${proxy.host}` : proxy.host);

const codeOf = (err: unknown): string => String((err as { code?: unknown })?.code ?? '');

/** The proxy itself did not answer */
export function proxyDown(host: string, proxy: URL, from: ProxyFrom, err: Error): NetworkError {
  const code = codeOf(err) || 'ECONNREFUSED';
  const why = err instanceof NetworkError ? err.message : `the proxy did not answer (${code}).`;
  return new NetworkError(`Could not reach ${host} through the proxy ${proxyName(proxy)}: ${why} Check ${PROXY_PLACE[from]}.`, code, err instanceof NetworkError && err.final, { cause: err });
}

/** The proxy answered, and not with a way to the host */
export function proxyRefused(host: string, proxy: URL, status: number, text: string): NetworkError {
  const start = `Could not reach ${host} through the proxy ${proxyName(proxy)}: `;
  if (status === 407) {
    const what = proxy.username ? 'the proxy turned down the user name and password in its address' : 'the proxy wants a user name and a password';
    return new NetworkError(`${start}${what}. Put them in network.proxy: http://name:password@${proxy.host}.`, 'EPROXYAUTH', true);
  }
  const said = `${status}${text ? ` ${text}` : ''}`;
  if (status >= 500) return new NetworkError(`${start}the proxy could not connect to it (${said}). If ${HERE} reaches ${host} without a proxy, add it to network.noProxy.`, 'EPROXY', false);
  return new NetworkError(`${start}the proxy does not allow it (${said}). Ask who runs the proxy, or add ${host} to network.noProxy if ${HERE} reaches it directly.`, 'EPROXY', true);
}

/** Verification failures that a certificate authority this process does not know explains */
export const UNKNOWN_ISSUER = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_UNTRUSTED', 'CERT_SIGNATURE_FAILURE']);

/** What the words about a certificate need to know of the settings */
export interface TlsFacts {
  /** The authority the certificate names as its issuer ('' when it could not be read) */
  issuer?: string;
  /** The names the certificate is for */
  names?: string;
  validTo?: string;
  /** network.caFile (or NODE_EXTRA_CA_CERTS), when one is set, and what is wrong with it */
  caFile?: { path: string; from: string; problem?: string };
  clientCert?: { path: string; problem?: string };
}

/** Whether a TLS error says that the server wants, or did not accept, a client certificate (OpenSSL's and BoringSSL's names) */
const WANTS_CLIENT_CERT = /ALERT_(CERTIFICATE_REQUIRED|BAD_CERTIFICATE|UNKNOWN_CA|CERTIFICATE_UNKNOWN|CERTIFICATE_EXPIRED|UNSUPPORTED_CERTIFICATE|CERTIFICATE_REVOKED|ACCESS_DENIED)/;
const HANDSHAKE_REFUSED = /ALERT_HANDSHAKE_FAILURE/;

/** The sentence for a TLS failure, or null when it is not one */
export function tlsWords(host: string, code: string, facts: TlsFacts): string | null {
  const start = `Could not reach ${host}: `;
  if (UNKNOWN_ISSUER.has(code)) {
    const by = code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ? 'its certificate is signed by itself' : `its certificate is signed by ${facts.issuer ? `"${facts.issuer}"` : 'an authority'}`;
    const known = code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ? `, and ${HERE} does not know it` : `, a certificate authority ${HERE} does not know`;
    const file = facts.caFile;
    const todo = !file
      ? "Set network.caFile in settings.json to that authority's certificate (a PEM file; your IT department has it)."
      : file.problem
        ? `${file.from} is set, but ${file.problem}.`
        : `${file.from} (${file.path}) does not hold it.`;
    return `${start}${by}${known}. ${todo}`;
  }
  if (code === 'CERT_HAS_EXPIRED') return `${start}its certificate expired${facts.validTo ? ` on ${facts.validTo}` : ''}. Tell who runs it, or check the clock of ${HERE}.`;
  if (code === 'CERT_NOT_YET_VALID') return `${start}its certificate is not valid yet. Check the clock of ${HERE}.`;
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return `${start}its certificate is for another name${facts.names ? ` (${facts.names})` : ''}. Check the address.`;
  if (WANTS_CLIENT_CERT.test(code) || HANDSHAKE_REFUSED.test(code)) {
    const mine = facts.clientCert;
    if (mine?.problem) return `${start}it asks for a client certificate, and ${mine.problem}.`;
    if (mine) return `${start}it did not accept the client certificate in network.clientCert (${mine.path}).`;
    return HANDSHAKE_REFUSED.test(code)
      ? `${start}it ended the secure connection. If it asks for a client certificate, set network.clientCert and network.clientKey in settings.json.`
      : `${start}it asks for a client certificate. Set network.clientCert and network.clientKey in settings.json.`;
  }
  if (/WRONG_VERSION_NUMBER|HTTP_REQUEST|PACKET_LENGTH_TOO_LONG/.test(code)) return `${start}it does not answer with https there. Check whether its address starts with http://.`;
  return null;
}

/** The error in a chain of causes that carries a code worth reading: this module's own, else the first TLS or socket code */
export function networkCause(err: unknown): { own?: NetworkError; code: string } {
  let code = '';
  for (let e = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof NetworkError) return { own: e, code: e.code };
    code ||= codeOf(e);
  }
  return { code };
}

/** A host that is not there, by the code a socket gives; null for any other failure */
export function goneWords(host: string, code: string): string | null {
  const start = `Could not reach ${host}: `;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `${start}${HERE} does not find that name (${code}). Check the address and your connection.`;
  if (code === 'ECONNREFUSED') return `${start}nothing answers there (${code}). Check the address, and that the server is running.`;
  if (/^(UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|EHOSTUNREACH|EHOSTDOWN|ENETUNREACH|ENETDOWN)$/.test(code)) return `${start}it did not answer${/^E/.test(code) ? ` (${code})` : ''}. Check your connection, or the VPN it needs.`;
  if (/^(ECONNRESET|EPIPE)$/.test(code)) return `${start}the connection was cut (${code}). Try again.`;
  return null;
}

/** The common name of a certificate's side ("Grid Internal CA"), else its organisation */
export function shownName(side: tls.PeerCertificate['subject'] | undefined): string {
  const one = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? ''));
  return one(side?.CN) || one(side?.O);
}
