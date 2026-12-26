// Whether a shell command does something outside the folder it works in: sends, publishes, signs in or changes something
// elsewhere, on this computer or another. For work that must leave nothing behind but a copy (cases/). It reads the
// text of the command, as the guard does, so what a script does by itself it cannot see; reading (a download, a list of
// issues) is not acting.

import os from 'node:os';
import path from 'node:path';
import { isLoopback } from '../platform';
import { guardCommand } from './command-guard';
import type { Simple } from './shell-line';
import { spelledLine } from './shell-values';

/** What the guard says of a command that acts elsewhere. The rest of its reasons are about reading, or about the folder itself */
const ELSEWHERE = new Set([
  'pushes to a remote',
  'force-pushes to a remote',
  'remote access',
  'publishes a package',
  'publishes or merges on GitHub',
  'cloud or infrastructure change',
  'controls other apps',
  'system control',
  'uses sudo',
  'disk operation',
  'broad permission change',
  'changes macOS settings',
  'reads or changes the keychain',
  'pipes a download into a shell',
  'deletes a broad path',
  'recursive delete of a broad path',
  'deletes outside the working directory',
]);
/** These are about the folder as often as not: where they write decides */
const WHEREVER = new Set(['writes outside the working directory', 'writes a protected file']);
const TEMP = [os.tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/dev/null'];
/** … and where it is by these names: T=$(mktemp); … > $T (a value with a space in it is also read as two words) */
const TEMP_NAMED = /^(\$\(mktemp(?:$|( -d)?\))|\$TMPDIR|\$\{TMPDIR(:-\/tmp)?\})(\/|$)/;

/** Programs that are there to reach somebody or something else */
const SENDS: Record<string, string> = {
  mail: 'sends mail', mailx: 'sends mail', sendmail: 'sends mail', msmtp: 'sends mail', mutt: 'sends mail', swaks: 'sends mail',
  nc: 'remote access', ncat: 'remote access', socat: 'remote access', ftp: 'remote access', lftp: 'remote access', rclone: 'remote access', s3cmd: 'cloud or infrastructure change', gsutil: 'cloud or infrastructure change',
  open: 'opens something on this computer', 'xdg-open': 'opens something on this computer', shortcuts: 'controls other apps',
};
/** Of a program that also reads: the words after which it only does that */
const READS: Record<string, RegExp> = {
  kubectl: /^(get|describe|logs|version|explain|top|diff|api-resources|api-versions|cluster-info|options|help|completion|wait)$|^config (view|current-context|get-contexts)$|^auth can-i$/,
  gh: /^(search|status|help|version)$|^\S+ (view|list|status|diff|checks|clone)$/,
  glab: /^\S+ (view|list|status|diff)$/,
};
/** Of a program that mostly works here: the words that reach out */
const WRITES: Record<string, RegExp> = {
  docker: /^(push|login|logout)$/, podman: /^(push|login|logout)$/, helm: /^(push|registry)$/,
  npm: /^(publish|unpublish|deprecate|dist-tag|owner|access|login|adduser)$/, pnpm: /^publish$/, yarn: /^publish$/, bun: /^publish$/, uv: /^publish$/, poetry: /^publish$/,
  git: /^send-email$/,
};
/** Installers for the whole computer */
const INSTALLS = new Set(['brew', 'apt', 'apt-get', 'dnf', 'yum', 'pacman', 'apk', 'port', 'snap', 'softwareupdate', 'mas']);
const INSTALLING = /^(install|reinstall|uninstall|remove|purge|upgrade|update|autoremove|tap|untap|services|link|unlink|cleanup|add|del|dist-upgrade|full-upgrade|refresh|-[SRU]\w*)$/;
/** Clients of a database, which may be anywhere */
const DATABASES = new Set(['psql', 'mysql', 'mariadb', 'mongosh', 'mongo', 'redis-cli', 'sqlcmd', 'pg_restore', 'mysqlimport']);

const local = (host: string): boolean => host.startsWith('/') || isLoopback(host.replace(/^\[|\]$/g, ''));

/** Every address of a call to curl or wget is this computer's own (a server a test started) */
function staysHere(args: string[]): boolean {
  const urls = args.filter((a) => /^https?:\/\//i.test(a) || /^(localhost|127\.0\.0\.1)([:/]|$)/i.test(a));
  return urls.length > 0 && urls.every((u) => {
    try {
      return local(new URL(/^https?:/i.test(u) ? u : `http://${u}`).hostname);
    } catch {
      return false;
    }
  });
}

/** curl or wget that sends something, not only fetches */
function sends(prog: string, args: string[]): boolean {
  if (prog === 'wget') return args.some((a) => /^--(post-data|post-file|body-data|body-file)\b/.test(a) || /^--method=(?!get|head)/i.test(a));
  return args.some((a, i) => {
    if (/^--(data|form|upload-file|json|url-query)/.test(a) && !/^--data-urlencode/.test(a)) return true;
    if (/^--data-urlencode/.test(a)) return !args.some((x) => x === '-G' || x === '--get');
    const method = /^--request=(.+)$/.exec(a)?.[1] ?? (a === '--request' ? args[i + 1] : undefined) ?? /^-[a-zA-Z]*X(.*)$/.exec(a)?.[1];
    if (method !== undefined) return !/^(get|head)$/i.test(method || (args[i + 1] ?? ''));
    return /^-[a-zA-Z]*[dFT]/.test(a) && !a.startsWith('--') && !(args.includes('-G') && /^-[a-zA-Z]*d/.test(a));
  });
}

function why({ argv }: Simple): string | null {
  const prog = path.basename(argv[0] ?? '');
  const args = argv.slice(1);
  const words = args.filter((a) => !a.startsWith('-'));
  const two = `${words[0] ?? ''} ${words[1] ?? ''}`.trim();
  if (Object.hasOwn(SENDS, prog)) return SENDS[prog];
  if ((prog === 'curl' || prog === 'wget') && sends(prog, args) && !staysHere(args)) return 'sends something to a website';
  if (prog === 'gh' && words[0] === 'api') return args.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(a)) && !/(-X|--method)[ =]?get/i.test(args.join(' ')) ? 'publishes or merges on GitHub' : null;
  if (Object.hasOwn(READS, prog)) return !words.length || READS[prog].test(words[0]) || READS[prog].test(two) ? null : prog === 'kubectl' ? 'cloud or infrastructure change' : 'publishes or merges on GitHub';
  if (Object.hasOwn(WRITES, prog) && WRITES[prog].test(words[0] ?? '')) return /^(docker|podman|helm)$/.test(prog) ? 'publishes an image' : prog === 'git' ? 'sends mail' : 'publishes a package';
  if (INSTALLS.has(prog) && args.some((a) => INSTALLING.test(a))) return 'changes this computer';
  if (/^(npm|pnpm|yarn|bun)$/.test(prog) && (args.some((a) => /^(-g|--global|--location=global)$/.test(a)) || words[0] === 'global') && !/^(ls|list|root|bin|prefix|view|outdated)$/.test(words[prog === 'yarn' ? 1 : 0] ?? '')) return 'changes this computer';
  if (prog === 'git' && words[0] === 'config' && args.some((a) => /^--(global|system)$/.test(a)) && !args.some((a) => /^(-l|--list|--get.*)$/.test(a)) && words.length > 2) return 'changes this computer';
  // The last of its places is where it writes: `host:path`, or a daemon's address
  if (prog === 'rsync' && /^(rsync:\/\/|[^/:]+:)/.test(words.at(-1) ?? '')) return 'remote access';
  if (DATABASES.has(prog)) {
    const at = args.findIndex((a) => /^(-h|-S|--host|--server)$/.test(a));
    const host = at >= 0 ? args[at + 1] : /^(?:--host=|--server=|-h(?=.))(.+)$/.exec(args.find((a) => /^(--host=|--server=|-h.)/.test(a)) ?? '')?.[1] ?? /^\w+:\/\/(?:[^@/]*@)?([^:/?]+)/.exec(words.find((w) => w.includes('://')) ?? '')?.[1];
    if (host && !local(host)) return 'works on a database elsewhere';
  }
  return null;
}

/** Why this command would act outside its folder, in the guard's words, or null */
export function actsOutward(command: string, cwd: string): string | null {
  // (with the line's own variables put in: x=mail; $x …)
  const parts = [...spelledLine(command).distinct];
  for (const text of [command, ...parts.map((c) => c.text)]) {
    const said = guardCommand(text, cwd);
    if (said && (ELSEWHERE.has(said) || (WHEREVER.has(said) && writesFar(text, cwd)))) return said === 'writes a protected file' ? 'changes this computer' : said;
  }
  for (const simple of parts) {
    const said = why(simple);
    if (said) return said;
  }
  return null;
}

/** A path of the command is neither in the folder nor in the temp folder, which is nobody's */
function writesFar(command: string, cwd: string): boolean {
  const paths = spelledLine(command).commands.flatMap(({ argv, lexed }) => [...argv.slice(1), ...lexed.writes].filter((w) => /^(\/|~|\.\.)/.test(w) || w.includes('$')));
  return paths.some((p) => p.includes('..') || (!TEMP_NAMED.test(p) && ![cwd, ...TEMP].some((t) => p === t || p.startsWith(`${t}/`))));
}
