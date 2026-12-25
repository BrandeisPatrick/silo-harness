// Commands that walk a folder and follow the links in it: grep -R, rg -L, find -L … -exec, cp -RL, tar -h, rsync -L, zip -r,
// diff -r. A link anywhere below can lead to a secret, which the command's text does not show, so the folder is looked at
// first, up to a number of entries. A plain grep -r or rg reads no link it meets, only the folder it is given.

import fs from 'node:fs';
import path from 'node:path';
import { filesNamed, isSecretPath, leadsToSecret, type LineFolders, LOOKED_LAST, MAX_BELOW, operands, placements, realish, searchWalk } from './paths';

/** A file that can be a secret by its name and place; not each *.pem and *.key, which packages bring for their tests */
const SECRET_FILE = /^(\..*|id_.*|credentials.*|.*_history|(config|settings)\.json)$/;
/** What find runs on files without reading them */
const NOT_READING = new Set(['rm', 'rmdir', 'touch', 'chmod', 'chown', 'chgrp', 'ls', 'stat', 'test', '[', 'du', 'mv', 'ln', 'echo', 'basename', 'dirname', 'readlink', 'realpath']);

/** What a command reads: below these, and how it takes a link: into a folder too (follow), a file by its name (files), only the folder it is given (root) */
interface Reads {
  roots: string[];
  links: 'follow' | 'files' | 'root';
}

function recursiveRead(prog: string, args: string[]): Reads | null {
  const walk = searchWalk(prog, args);
  if (walk) {
    const { roots, values } = walk;
    if (prog === 'find') {
      if (!args.some((a, i) => /^-(exec|execdir|ok|okdir)$/.test(a) && !NOT_READING.has(path.basename(args[i + 1] ?? '')))) return null;
      if (args.some((a) => /^-[HPEXsxd]*L[HPEXsxd]*$|^-follow$/.test(a))) return { roots, links: 'follow' };
      return { roots, links: args.some((a, i) => a === '-type' && args[i + 1] === 'f') ? 'root' : 'files' };
    }
    const followed = prog.startsWith('fd') ? values.has('-L') || values.has('--follow') : prog.endsWith('grep') ? values.has('-R') || values.has('-S') || values.has('--dereference-recursive') : values.has('--follow') || values.has(prog === 'ag' ? '-f' : '-L');
    // (fd lists names, unless it runs something on them)
    if (prog.startsWith('fd') && !['-x', '-X', '--exec', '--exec-batch'].some((o) => values.has(o))) return null;
    return { roots, links: followed ? 'follow' : 'root' };
  }
  const has = (values: Map<string, string[]>, ...names: string[]) => names.some((n) => values.has(n));
  switch (prog) {
    case 'cp': {
      const { ops, values } = operands(args, 't', ['--target-directory']);
      // (a Mac's cp -r is its -RL)
      const mac = process.platform === 'darwin' && has(values, '-r') && !has(values, '-R', '-a', '-P', '-H');
      if (!(mac || has(values, '-L', '--dereference')) || !has(values, '-r', '-R', '-a', '--recursive', '--archive')) return null;
      return { roots: has(values, '-t', '--target-directory') ? ops : ops.slice(0, -1), links: 'follow' };
    }
    case 'rsync': {
      const { ops, values } = operands(args, 'efBTM', ['--exclude', '--include', '--filter', '--files-from', '--exclude-from', '--include-from', '--rsh']);
      return has(values, '-L', '--copy-links', '--copy-unsafe-links', '--copy-dirlinks') ? { roots: ops.slice(0, -1), links: 'follow' } : null;
    }
    case 'zip': {
      const { ops, values } = operands(args, 'bintxP', []);
      return has(values, '-r', '-R', '--recurse-paths') && !has(values, '-y', '--symlinks') ? { roots: ops.slice(1), links: 'follow' } : null;
    }
    case 'diff': {
      const { ops, values } = operands(args, 'ICUFWxXS', ['--exclude', '--exclude-from', '--ignore-matching-lines', '--starting-file']);
      return has(values, '-r', '--recursive') && !has(values, '--no-dereference') ? { roots: ops, links: 'follow' } : null;
    }
    case 'tar':
    case 'bsdtar':
    case 'gtar': {
      // The old way to write them: tar chf x.tar dir, whose first word is options, each value a word after it
      const old = args[0] && !args[0].startsWith('-') ? args[0] : '';
      const given = [...old].filter((c) => 'fbCTX'.includes(c)).length;
      const { ops, values } = operands(old ? args.slice(1 + given) : args, 'fbCTX', ['--file', '--directory', '--exclude', '--files-from', '--exclude-from', '--transform']);
      if (!(has(values, '-h', '-L', '--dereference') || /[hL]/.test(old)) || !(has(values, '-c', '-r', '-u', '--create', '--append', '--update') || /[cru]/.test(old))) return null;
      const into = [...(values.get('-C') ?? []), ...(values.get('--directory') ?? [])];
      return { roots: into.length ? into.flatMap((d) => ops.map((o) => path.join(d, o))) : ops, links: 'follow' };
    }
    default:
      return null;
  }
}

/** True when a simple command reads folders with all that is in them and a link there leads to a secret, as far as the look goes */
export function followsToSecret(prog: string, args: string[], folders: LineFolders): boolean {
  const reads = recursiveRead(prog, args);
  if (!reads) return false;
  const roots = reads.roots.length ? reads.roots : ['.'];
  return holdsLinkToSecret([...new Set(roots.flatMap((r) => placements(r, folders) ?? []).flatMap(filesNamed))], realish(folders.dirs[0]), reads.links);
}

const within = (dir: string, p: string): boolean => p === dir || p.startsWith(dir === '/' ? dir : `${dir}/`);

function holdsLinkToSecret(roots: string[], cwd: string, links: Reads['links']): boolean {
  let left = MAX_BELOW;
  const seen = new Set<string>();
  // `led`: a link led out of the folder that is walked, so what is there counts by its own name too
  const next: { dir: string; led: boolean }[] = [];
  const last: typeof next = [];
  for (const root of roots) {
    const dir = realish(root);
    const led = !within(cwd, dir) && within(path.resolve(cwd), realish(path.dirname(root)));
    if (links !== 'root' || led) next.push({ dir, led });
  }
  const tops = next.map((n) => n.dir);
  for (let at = next.shift() ?? last.shift(); at && left > 0; at = next.shift() ?? last.shift()) {
    if (seen.has(at.dir)) continue;
    seen.add(at.dir);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(at.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (left-- <= 0) break;
      const p = path.join(at.dir, e.name);
      if (e.isSymbolicLink()) {
        if (links === 'root') continue;
        const real = realish(p);
        // (a .env that is a link to the project's own .env is read as a .env is)
        if (leadsToSecret(real, '/', real) && !(isSecretPath(p) && [cwd, ...tops].some((top) => within(top, real)))) return true;
        if (links !== 'follow' || !fs.statSync(real, { throwIfNoEntry: false })?.isDirectory()) continue;
        (LOOKED_LAST.has(e.name) ? last : next).push({ dir: real, led: at.led || !tops.some((top) => within(top, real)) });
      } else {
        if (at.led && (e.isDirectory() || SECRET_FILE.test(e.name)) && leadsToSecret(p, '/', p)) return true;
        if (e.isDirectory()) (LOOKED_LAST.has(e.name) ? last : next).push({ dir: p, led: at.led });
      }
    }
  }
  return false;
}
