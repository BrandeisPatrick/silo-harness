// What becomes of a text a command line holds: a here-document, or what echo prints. Kept (in a file, a commit, on the
// screen) it is only words, whatever it says. Run by something in the line it is commands, or the code of a program.
// Kept has to be plain from the line. Whatever is not known here counts as run: the guard reads it, the audit log tells it.

import path from 'node:path';
import { argvOf, bare, NULL_DEVICES, programName, SHELLS } from './shell-words';

/** `kept`: only words. `code`: another language runs or loads it. `commands`: a shell does, or nobody can tell */
export type Use = 'kept' | 'code' | 'commands';

/** What a command is for the questions here (shell-line.ts makes them) */
export interface Placed {
  argv: string[];
  prog: string;
  text: string;
  writes: string[];
  op: string;
  /** How many commands of the line come before it */
  order: number;
  /** The commands it stands among, and its place there */
  among: { list: Placed[]; outer: Placed | null; as: 'words' | 'reads' | 'run' };
  at: number;
  /** The command sudo or doas runs, by its words */
  inner: string | null;
}

/** They give what they read on, as it is */
export const PASS_ON = new Set(['cat', 'tee', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'wc', 'sort', 'uniq', 'tr', 'cut', 'nl', 'fold', 'fmt', 'column', 'rev', 'tac', 'pbcopy']);
export const PRINT = new Set(['echo', 'printf', 'print']);
/** What reads a program of its own language, or a list of what to do, on its standard input */
const READS_CODE = /^(?:python[\d.]*|pypy3?|node|deno|bun|ruby|perl|php|lua|R|Rscript|osascript|swift|psql|mysql|mariadb|sqlite3|sqlcmd|duckdb|mongosh?|redis-cli|kubectl|jq|bc|dc|gnuplot|awk|gawk|sed)$/;
/** True for a program whose words may be code of a language */
export const runsCode = (prog: string): boolean => READS_CODE.test(prog);
/** They start no file of the line and nothing it holds: a script written beside them stays one */
const QUIET = new Set([...PASS_ON, ...PRINT, '', 'ls', 'rg', 'stat', 'mkdir', 'cd', 'pwd', 'true', 'false', ':', 'test', '[', '[[', 'diff', 'cmp', 'date', 'touch', 'rm', 'rmdir', 'sleep', 'gh', 'for', 'fi', 'done', 'esac', '}', ')']);
const QUIET_GIT = new Set(['add', 'status', 'diff', 'log', 'show', 'commit', 'tag', 'notes', 'push', 'branch', 'rev-parse', 'ls-files']);
/** Files that are read, not started, whatever comes after them */
const PROSE = /\.(?:md|markdown|txt|rst|adoc|csv|tsv|svg|css|html?)$/i;
const CODE = /\.(?:[cm]?[jt]sx?|json[c5]?|ya?ml|toml|ini|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|m|mm|cs|php|sql|graphql|proto|vue|svelte|scss|less|xml|tf|lua|r|jl|ipynb)$/i;
/** True for a file that no shell reads */
export const noScript = (file: string): boolean => PROSE.test(file) || CODE.test(file);
/** Files something starts by itself: hooks, jobs, start-up files */
const BY_ITSELF = /(?:^|\/)(?:\.git|\.husky|hooks|cron[^/]*|LaunchAgents|LaunchDaemons|\.(?:zsh|bash)[^/]*|\.profile|\.envrc)(?:\/|$)|^\/(?:etc|dev|proc)\//i;
/** A command that changes what the names of others mean, or where their output goes */
const HIDES = /^[({\s]*(?:(?:do|then|else|elif|if|while|until|!)\s+)*(?:[\w.-]+\s*\(\)|(?:function|alias|trap|enable|exec|eval|source|\.|coproc|hash|setopt|set)(?=\s|$)|(?:export\s+)?PATH=)|>\(|>&\s*(?:[3-9]|\$)/;
/** $_ is the last word of the command before; ${!x} and zsh's ${(P)x} the variable that x names */
const NAMED_ELSEWHERE = /\$(?:_\b|\{(?:_\}|[!(]))/;
/** The end of a group or a loop, which may read for it: done < list */
const GROUP_ENDS = /^(?:\}|\)|done|fi|esac)/;
/** Messages: the words of git commit -m, gh pr create --body */
const writesMessage = (argv: string[]): boolean => {
  const prog = programName(argv[0]);
  if (prog === 'gh') return ['pr', 'issue', 'release', 'gist', 'discussion'].includes(argv[1] ?? '');
  return prog === 'git' && ['commit', 'tag', 'notes'].includes(argv[1] ?? '');
};

const worst = (uses: Use[]): Use => (uses.includes('commands') ? 'commands' : uses.includes('code') ? 'code' : 'kept');
/** More commands than this are not gone through for each file */
const MANY = 400;
const DEEP = 6;

export class DocUse {
  /** The line hides what its names mean: nothing in it is plainly kept */
  private hides: boolean;
  private loops: boolean;
  /** Where the last group of a list ends that sends its output on */
  private groups = new Map<Placed[], number>();
  private known = new Map<Placed, Use>();

  constructor(private all: Placed[]) {
    // (of its commands, not of the texts they are given: JavaScript has a for and a ${(…)} of its own)
    this.hides = all.some((c) => NAMED_ELSEWHERE.test(c.text) || HIDES.test(bare(c.text)));
    this.loops = all.some((c) => c.op === '&' || /(?:^|[\s;|&({])(?:while|until|for|repeat|select)\s/.test(c.text));
  }

  /** What becomes of a text `by` reads on its standard input */
  read(by: Placed): Use {
    if (this.hides) return 'commands';
    const use = this.reads(by);
    return use === 'kept' ? this.printed(by) : use;
  }

  /** What becomes of what `by` prints, with all that reads it in turn */
  printed(by: Placed, deep = 0): Use {
    if (this.hides || deep > DEEP) return 'commands';
    const had = this.known.get(by);
    if (had) return had;
    // (asked for again before it is known: one command gives it to the next and back)
    this.known.set(by, 'commands');
    const use = this.output(by, deep);
    this.known.set(by, use);
    return use;
  }

  private output(by: Placed, deep: number): Use {
    const { list, outer, as } = by.among;
    const files: string[] = [];
    let k = by.at;
    files.push(...written(by));
    while (list[k + 1]?.op === '|') {
      const use = this.reads(list[++k], deep);
      if (use !== 'kept') return use;
      files.push(...written(list[k]));
    }
    // A group's output goes where the group's does: { cat …; } > run.sh, (cat …) | sh, for … done | sh
    if (this.sentOn(list) > k) return 'commands';
    const uses: Use[] = files.length ? [this.inFiles(files, list.slice(by.at, k + 1), deep)] : [];
    if (outer) uses.push(as === 'run' ? this.printed(outer, deep + 1) : this.asWords(outer, deep + 1));
    return worst(uses);
  }

  private sentOn(list: Placed[]): number {
    let last = this.groups.get(list);
    if (last === undefined) {
      last = -1;
      for (const [i, c] of list.entries()) if (GROUP_ENDS.test(c.text) && (c.writes.length || list[i + 1]?.op === '|')) last = i;
      this.groups.set(list, last);
    }
    return last;
  }

  /** What a program makes of what it reads. `kept`: it gives it on, or files it away */
  private reads(by: Placed, deep = 0): Use {
    const argv = by.inner ? argvOf(by.inner).argv : by.argv;
    const prog = programName(argv[0]);
    if (PASS_ON.has(prog) || writesMessage(argv)) return 'kept';
    if (prog === 'read') return this.inVariables(argv.slice(1).filter((a) => !a.startsWith('-')), by, deep);
    if (prog === 'kubectl' && argv.includes('exec')) return 'commands';
    return READS_CODE.test(prog) ? 'code' : 'commands';
  }

  /** What becomes of a text that is put into another command's words: "$(cat <<EOF …)" */
  private asWords(by: Placed, deep: number): Use {
    const names = [...by.text.matchAll(/(?:^|\s)([A-Za-z_]\w*)\+?=/g)].map((m) => m[1]);
    if (!by.argv.length || ['local', 'declare', 'typeset', 'readonly'].includes(by.prog)) return this.inVariables(names, by, deep);
    if (writesMessage(by.argv)) return 'kept';
    if (PRINT.has(by.prog)) return this.printed(by, deep);
    return READS_CODE.test(by.prog) && by.prog !== 'kubectl' ? 'code' : 'commands';
  }

  private inVariables(names: string[], by: Placed, deep: number): Use {
    if (!names.length || deep > DEEP || this.all.length > MANY || names.some((n) => process.env[n] !== undefined || /^[a-z]*path$/i.test(n))) return 'commands';
    const uses = new RegExp(`\\$\\{?[^A-Za-z_\\s]?(?:${names.join('|')})\\b`);
    if (this.all.some((c) => /^(?:export|declare|typeset)$/.test(c.prog))) return 'commands';
    return worst(this.all.filter((c) => c !== by && uses.test(c.text)).map((c) => (writesMessage(c.argv) ? 'kept' : PRINT.has(c.prog) ? this.printed(c, deep + 1) : 'commands')));
  }

  private inFiles(files: string[], by: Placed[], deep: number): Use {
    if (this.all.length > MANY || files.some((f) => /[$`(*?[]/.test(f) || BY_ITSELF.test(f))) return 'commands';
    const own = new Set(by);
    for (let up = by[0].among.outer; up; up = up.among.outer) own.add(up);
    const last = by[by.length - 1].order;
    const names = files.map((f) => path.basename(f));
    const later = this.all.filter((c) => !own.has(c) && (this.loops || c.order > last));
    // (a wildcard or a variable may be its name too)
    const takes = (c: Placed): boolean => names.some((n) => c.text.includes(n)) || /[$*?[`]/.test(c.text);
    // (timeout 100 node a.js: a language's program somewhere before the file, and no shell)
    const loads = (c: Placed): boolean => {
      const at = c.argv.findIndex((a) => READS_CODE.test(programName(a)));
      return at >= 0 && files.every((f) => noScript(f)) && !c.argv.slice(0, at).some((a) => names.some((n) => a.includes(n))) && !c.argv.some((a) => SHELLS.has(programName(a)));
    };
    const quiet = (c: Placed): boolean => QUIET.has(c.prog) || (c.prog === 'git' && QUIET_GIT.has(c.argv[1] ?? ''));
    const uses: Use[] = [];
    for (const c of later) {
      // One that only shows it, or puts it into another file: then it is what becomes of that. A loop reads it (done < list)
      if (quiet(c)) uses.push(!takes(c) || c.prog === 'git' ? 'kept' : GROUP_ENDS.test(c.text) ? 'commands' : this.printed(c, deep + 1));
      else if (takes(c)) uses.push(loads(c) ? 'code' : 'commands');
      else if (!files.every((f) => PROSE.test(f))) uses.push(files.every((f) => noScript(f)) ? 'code' : 'commands');
      if (uses[uses.length - 1] === 'commands') break;
    }
    return worst(uses);
  }
}

/** The files a command that gives its input on puts it into */
function written(by: Placed): string[] {
  const argv = by.inner ? argvOf(by.inner).argv : by.argv;
  return [...by.writes, ...(programName(argv[0]) === 'tee' ? argv.slice(1).filter((a) => !a.startsWith('-')) : [])].filter((f) => !NULL_DEVICES.has(f));
}
