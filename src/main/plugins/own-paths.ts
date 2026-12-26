// A file of a plugin, named as it was in the project it was made in: `python3 tools/totals.py`. Installed, a command
// starts in the project of whoever has it, and there is no tools/totals.py. This finds such paths in a line and writes
// the line that leads to the file (check-paths.ts says it, from-project.ts puts it right).

import path from 'node:path';

/** What a program that runs a file is given as one */
export const SCRIPT = /\.(?:[cm]?[jt]s|py|rb|sh|bash|pl|php)$/i;
/** A word of a shell line, its quoted parts with it. (A backtick ends one: in a text it is where a command begins.) */
const WORD = /(?:"[^"]*"|'[^']*'|[^\s"'`;|&<>()])+/g;
/** --config=…, NAME=…; the project's folder; then the path, and what a sentence or a rule puts behind it */
const PARTS = /^((?:--?[\w-]+|[A-Za-z_]\w*)=)?(?:\$\{?(?:CLAUDE|SILO)_PROJECT_DIR\}?\/)?(.+?)((?::\*|[.,:;!?*])*)$/s;

export interface Led {
  /** The line, with paths that lead to the files */
  text: string;
  /** The files it named, by their paths in the plugin */
  files: string[];
}

/** `fileOf`: the path in the plugin of the file such a path means, or null. `bare`: without quotes, as in a permission rule. */
export function leadTo(line: string, fileOf: (rel: string) => string | null, bare = false): Led {
  const files: string[] = [];
  const put = (text: string, quoted: boolean): string =>
    text.replace(WORD, (word) => {
      const said = word.replace(/"([^"]*)"|'([^']*)'/g, (_all, a?: string, b?: string) => a ?? b ?? '');
      const [, before = '', rel = '', after = ''] = PARTS.exec(said) ?? [];
      const file = rel && !/[$*?{}\n]|:\/\//.test(rel) && !path.isAbsolute(rel) && (rel.includes('/') || SCRIPT.test(rel)) ? fileOf(path.normalize(rel)) : null;
      if (file) {
        files.push(file);
        const at = `\${CLAUDE_PLUGIN_ROOT}/${file}`;
        // (within quotes, a quote of the word's own stays the kind it is)
        const own = quoted ? (/^(["']).*\1$/s.exec(word)?.[1] ?? '') : '"';
        return `${before}${own}${at}${own}${after}`;
      }
      // sh -c "python3 tools/totals.py": a line in a word
      return said === word ? word : word.replace(/"([^"]*)"|'([^']*)'/g, (all: string, a?: string, b?: string) => (/\s/.test(a ?? b ?? '') ? all[0] + put(a ?? b ?? '', true) + all[0] : all));
    });
  // (after a cd the paths are from there, and nobody can say where that is)
  if (/(?:^|[;&|(`]|\s)(?:cd|pushd)\s/.test(line)) return { text: line, files };
  return { text: put(line, bare), files: files.filter((f, i) => files.indexOf(f) === i) };
}
