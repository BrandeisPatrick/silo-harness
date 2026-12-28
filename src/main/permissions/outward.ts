// Whether a shell command does something outside the folder it works in: sends, publishes, signs in or changes something
// elsewhere, on this computer or another. For work that must leave nothing behind but a copy (cases/). It reads the
// text of the command, as the guard does, so what a script does by itself it cannot see; reading (a download, a list of
// issues) is not acting. Where a command writes and works is in outward-places.ts.

import path from 'node:path';
import { isLoopback } from '../platform';
import { guardCommand } from './command-guard';
import { oneLook } from './disk';
import { changesElsewhere, type Ground, withKnownFolders } from './outward-places';
import { gitWords, MANY_REASON, operands } from './paths';
import { type Simple, unreadReason } from './shell-line';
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
  // (nobody looked at the last of them)
  MANY_REASON,
]);
/** Programs that are there to reach somebody or something else */
const SENDS: Record<string, string> = {
  mail: 'sends mail', mailx: 'sends mail', sendmail: 'sends mail', msmtp: 'sends mail', mutt: 'sends mail', swaks: 'sends mail',
  socat: 'remote access', ftp: 'remote access', lftp: 'remote access', rclone: 'remote access', s3cmd: 'cloud or infrastructure change', gsutil: 'cloud or infrastructure change',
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
  hub: /^(push|pull-request|release|issue|merge|fork|create|delete|sync)$/,
};
/** Git's commands that send what is here to somebody, by one word or two */
const GIT_SENDS = /^(push|send-pack|http-push)(?= |$)|^(subtree|lfs) push$|^lfs (un)?lock$|^svn (dcommit|commit-diff|set-tree|branch|tag|mkdirs)$|^p4 submit$/;
const GIT_MAILS = /^(send-email|imap-send)(?= |$)/;
/** Silo itself: what it starts is held to none of this. These only show something */
const SILO = /^(silo|silo\.js|silo-harness)(@.*)?$/i;
const SILO_SHOWS = /^(doctor|usage|audit|help|cases list|flow record|space list|(provider|plugin) list|config (get|list|path))$/;
/** Programs that start another by its name, or from its file */
const STARTS = new Set(['npx', 'bunx', 'pnpx', 'npm', 'pnpm', 'yarn', 'node', 'bun', 'deno', 'electron']);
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

function whyGit(argv: string[]): string | null {
  const { sub, rest } = gitWords(argv);
  const words = rest.filter((a) => !a.startsWith('-'));
  const two = `${sub} ${words[0] ?? ''}`.trim();
  if (GIT_SENDS.test(two)) return 'pushes to a remote';
  if (GIT_MAILS.test(two)) return 'sends mail';
  if (/^credential(-\S+)? (approve|reject|store|erase)$/.test(two)) return 'reads or changes the keychain';
  if (/^maintenance (start|stop|register|unregister)$/.test(two)) return 'changes this computer';
  const asks = /^(get|list)$/.test(words[0] ?? '') || rest.some((a) => /^(-l|--list|--get.*)$/.test(a));
  if (sub === 'config' && rest.some((a) => /^--(global|system)$/.test(a)) && !asks && (words.length > 1 || rest.some((a) => /^(-e|--edit|--unset.*|--re\w+-section)$/.test(a)))) return 'changes this computer';
  return null;
}

/** The words Silo is given by this command, or null when it does not start it */
function siloIs(argv: string[]): string[] | null {
  const at = argv.findIndex((w) => SILO.test(path.basename(w)));
  const starts = at === 0 || (at > 0 && STARTS.has(path.basename(argv[0])) && argv.slice(1, at).every((w) => w.startsWith('-') || /^(run|exec|x|dlx)$/.test(w)));
  return starts ? argv.slice(at + 1) : null;
}

function why(argv: string[]): string | null {
  // (a Mac's disk does not tell Mail from mail)
  const prog = path.basename(argv[0] ?? '').toLowerCase();
  const args = argv.slice(1);
  const words = args.filter((a) => !a.startsWith('-'));
  const two = `${words[0] ?? ''} ${words[1] ?? ''}`.trim();
  if (Object.hasOwn(SENDS, prog)) return SENDS[prog];
  if (prog === 'git') return whyGit(argv);
  if (prog === 'nc' || prog === 'ncat' || prog === 'netcat') {
    // (one that waits for a call makes none)
    const { ops, values } = operands(args, 'cegGiImopPqsTVwxX');
    return !values.has('-x') && (args.some((a) => /^-[a-zA-Z]*l/.test(a)) || local(ops[0] ?? '')) ? null : 'remote access';
  }
  const silo = siloIs(argv);
  if (silo && !SILO_SHOWS.test(silo.filter((a) => !a.startsWith('-')).slice(0, 2).join(' ')) && !SILO_SHOWS.test(silo[0] ?? '') && !silo.some((a) => /^(--help|-h|--version)$/.test(a))) return 'starts Silo itself';
  if ((prog === 'curl' || prog === 'wget') && sends(prog, args) && !staysHere(args)) return 'sends something to a website';
  if (prog === 'gh' && words[0] === 'api') return args.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(a)) && !/(-X|--method)[ =]?get/i.test(args.join(' ')) ? 'publishes or merges on GitHub' : null;
  if (Object.hasOwn(READS, prog)) return !words.length || READS[prog].test(words[0]) || READS[prog].test(two) ? null : prog === 'kubectl' ? 'cloud or infrastructure change' : 'publishes or merges on GitHub';
  if (Object.hasOwn(WRITES, prog) && WRITES[prog].test(words[0] ?? '')) return /^(docker|podman|helm)$/.test(prog) ? 'publishes an image' : prog === 'hub' ? 'publishes or merges on GitHub' : 'publishes a package';
  if (INSTALLS.has(prog) && args.some((a) => INSTALLING.test(a))) return 'changes this computer';
  if (/^(npm|pnpm|yarn|bun)$/.test(prog) && (args.some((a) => /^(-g|--global|--location=global)$/.test(a)) || words[0] === 'global') && !/^(ls|list|root|bin|prefix|view|outdated)$/.test(words[prog === 'yarn' ? 1 : 0] ?? '')) return 'changes this computer';
  // The last of its places is where it writes: `host:path`, or a daemon's address
  if (prog === 'rsync' && /^(rsync:\/\/|[^/:]+:)/.test(words.at(-1) ?? '')) return 'remote access';
  if (DATABASES.has(prog)) {
    const at = args.findIndex((a) => /^(-h|-S|--host|--server)$/.test(a));
    const host = at >= 0 ? args[at + 1] : /^(?:--host=|--server=|-h(?=.))(.+)$/.exec(args.find((a) => /^(--host=|--server=|-h.)/.test(a)) ?? '')?.[1] ?? /^\w+:\/\/(?:[^@/]*@)?([^:/?]+)/.exec(words.find((w) => w.includes('://')) ?? '')?.[1];
    if (host && !local(host)) return 'works on a database elsewhere';
  }
  return null;
}

/** Git's own names for its commands (alias.p = push), lower case, as the line gives them: git -c alias.p=push, git config alias.p push, GIT_CONFIG_KEY_0 */
function aliasesIn(parts: readonly Simple[]): Record<string, string> {
  const out: Record<string, string> = {};
  const words = parts.flatMap((c) => c.lexed.words);
  for (const w of words) {
    const key = /^GIT_CONFIG_KEY_(\d+)=alias\.(.+)$/i.exec(w);
    if (key) out[key[2].toLowerCase()] = words.find((v) => v.startsWith(`GIT_CONFIG_VALUE_${key[1]}=`))?.replace(/^\w+=/, '') ?? '';
  }
  for (const { argv, prog } of parts) {
    if (prog !== 'git') continue;
    const { sub, rest, before } = gitWords(argv);
    before.forEach((b, i) => {
      const said = b === '-c' ? before[i + 1] : /^--config-env(?:=(.*))?$/s.test(b) ? `${(b.split('=')[1] ?? before[i + 1] ?? '')}=` : '';
      const m = /^alias\.([^=]+)=?(.*)$/is.exec(said ?? '');
      // (what --config-env takes from a variable is not to be seen here)
      if (m) out[m[1].toLowerCase()] = b === '-c' ? m[2] : '';
    });
    const at = sub === 'config' ? rest.findIndex((a) => /^alias\./i.test(a)) : -1;
    if (at >= 0 && rest[at + 1] !== undefined) out[rest[at].slice(6).toLowerCase()] = rest[at + 1];
  }
  return out;
}

const quoted = (argv: readonly string[]): string => argv.map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
/** Commands of one line that are looked at one by one */
const MOST_ALONE = 200;
/** Aliases that lead to others */
const MOST_ALIASES = 10;

/** Of those: what is about a place on this computer */
const ABOUT_PLACES = new Set(['deletes a broad path', 'recursive delete of a broad path', 'deletes outside the working directory', MANY_REASON]);

export interface Outward extends Ground {
  /** Where on this computer it works says nothing: only whether it reaches somebody or something else */
  anywhere?: true;
  /** The aliases of git there are, by their names in lower case */
  aliases?: Readonly<Record<string, string>>;
}

/** What nobody can read may do anything */
export const NOT_KNOWN = 'cannot be read to its end';

/** Why this command would act outside its folder, in the guard's words, or null */
export function actsOutward(command: string, cwd: string, ground: Outward = {}): string | null {
  try {
    // (an agent's own line is refused before anybody asks here; a hook's is not)
    return unreadReason(command) ? NOT_KNOWN : outwardIn(command, cwd, ground, 0);
  } catch {
    return NOT_KNOWN;
  }
}

function outwardIn(command: string, cwd: string, ground: Outward, depth: number): string | null {
  const root = path.resolve(ground.root ?? cwd);
  const line = withKnownFolders(command, root);
  // (with the line's own variables put in: x=mail; $x …)
  const parts = [...spelledLine(line).distinct];
  return oneLook(() => {
    // The guard has one reason for a line, the first it meets: where that one is about something else, each command is
    // asked for alone. (Of a line with more than anybody reads, that reason will do)
    const outward = (said: string | null): said is string => !!said && ELSEWHERE.has(said) && !(ground.anywhere && ABOUT_PLACES.has(said));
    const first = guardCommand(line, cwd, [root]);
    const texts = first ? new Set(parts.map((c) => c.text)) : [];
    if (outward(first) || (first && [...texts].length > MOST_ALONE)) return first;
    for (const text of texts) {
      const said = guardCommand(text, cwd, [root]);
      if (outward(said)) return said;
    }
    for (const simple of parts) {
      const said = why(simple.argv) ?? (simple.bare ? why(simple.bare) : null);
      if (said) return said;
    }
    const elsewhere = ground.anywhere ? null : changesElsewhere(line, cwd, ground);
    if (elsewhere) return elsewhere;
    const aliases = { ...ground.aliases, ...aliasesIn(parts) };
    for (const { prog, argv } of parts) {
      if (prog !== 'git') continue;
      const { sub, rest, before } = gitWords(argv);
      const name = sub.toLowerCase();
      if (!Object.hasOwn(aliases, name)) continue;
      const stands = aliases[name].trim();
      if (!stands || depth >= MOST_ALIASES) return 'runs an alias of git that cannot be read';
      const runs = stands.startsWith('!') ? `${stands.slice(1)} ${quoted(rest)}` : `git ${quoted(before)} ${stands} ${quoted(rest)}`;
      const said = outwardIn(runs, cwd, { ...ground, aliases }, depth + 1);
      if (said) return said;
    }
    return null;
  });
}
