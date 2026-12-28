// The websites a sandboxed command may reach (sandbox.allowSites): a site's name as it is written in settings.json and
// in Settings, and whether a host is one of them.

/** One entry: `registry.npmjs.org`, `*.pypi.org` (`wide`: every name under it, not pypi.org itself), either with a port. */
export interface AllowedSite {
  name: string;
  wide: boolean;
  /** Null: the web's own ports, 80 and 443 */
  port: number | null;
}

const NAME = /^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/;

/** This Mac by name or address: "Local ports" opens those, never a website */
export const isThisMac = (host: string): boolean => /^(localhost|.*\.localhost|0\.0\.0\.0|127(\.\d+){3}|\[?::1?\]?)$/i.test(host);

/** An entry read, or null when it is not a site's name (a whole address, `*`, `*.com`, this Mac). */
export function parseSite(raw: unknown): AllowedSite | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\*\.)?([^\s/:*@?#]+)(?::(\d{1,5}))?$/.exec(raw.trim().replace(/\.$/, ''));
  if (!m) return null;
  let name = m[2].toLowerCase();
  try {
    // A name in another alphabet is looked up, and asked of the filter, in its xn-- form
    if (/[^\x00-\x7f]/.test(name)) name = new URL(`http://${name}`).hostname;
  } catch {
    return null;
  }
  const port = m[3] ? Number(m[3]) : null;
  if (!NAME.test(name) || isThisMac(name) || (port !== null && (port < 1 || port > 65535))) return null;
  // Every name under a whole ending (*.com) is no list
  if (m[1] && !name.includes('.')) return null;
  return { name, wide: !!m[1], port };
}

/** The entries of a list that are sites; the rest are left out (checkSetting names them). */
export function sitesOf(list: unknown): AllowedSite[] {
  return Array.isArray(list) ? list.map(parseSite).filter((s): s is AllowedSite => s !== null) : [];
}

/** The entry that covers a host and port, an exact one first; null when none does. */
export function siteFor(sites: readonly AllowedSite[], host: string, port: number): AllowedSite | null {
  const h = host.toLowerCase().replace(/\.$/, '');
  const fits = sites.filter((s) => (s.port === null ? port === 443 || port === 80 : port === s.port) && (s.wide ? h.endsWith(`.${s.name}`) : h === s.name));
  return fits.find((s) => !s.wide) ?? fits[0] ?? null;
}
