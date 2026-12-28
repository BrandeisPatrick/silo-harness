// The links between the documents lead somewhere: the file is there, and the heading a link names is in it.
// Run: node test/docs-links.js
const fs = require('node:fs');
const path = require('node:path');
const { check, done } = require('./support/check.js');
const root = path.join(__dirname, '..');

const files = ['README.md', 'CHANGELOG.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)];
/** Without code, where a link is an example */
const prose = (text) => text.replace(/^( *)(```|~~~)[\s\S]*?^\1\2/gm, '').replace(/`[^`\n]*`/g, '');
const named = new Map();
/** The names GitHub gives the headings of a file: lower case, no punctuation, a dash for each space, "-1" for the second */
function headings(file) {
  if (named.has(file)) return named.get(file);
  const seen = new Map();
  const text = fs.readFileSync(file, 'utf8').replace(/^( *)(```|~~~)[\s\S]*?^\1\2/gm, '');
  const out = new Set([...text.matchAll(/<a (?:id|name)="([^"]+)"/g)].map((m) => m[1]));
  for (const [, title] of text.matchAll(/^#{1,6} +(.+?) *#*$/gm)) {
    const plain = title.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const n = seen.get(plain) ?? 0;
    seen.set(plain, n + 1);
    out.add(n ? `${plain}-${n}` : plain);
  }
  named.set(file, out);
  return out;
}

const dead = [];
let count = 0;
for (const f of files) {
  for (const [, target] of prose(fs.readFileSync(path.join(root, f), 'utf8')).matchAll(/\]\(([^)\s]+)(?: "[^"]*")?\)/g)) {
    if (/^[a-z][a-z+.-]*:/i.test(target)) continue;
    count++;
    const [to, heading] = target.split('#');
    const file = to ? path.join(root, path.dirname(f), decodeURIComponent(to)) : path.join(root, f);
    if (!fs.existsSync(file)) dead.push(`${f}: ${target} (no such file)`);
    else if (heading && file.endsWith('.md') && !headings(file).has(heading)) dead.push(`${f}: ${target} (no such heading)`);
  }
}
check(`the links between the documents (${count}) lead somewhere`, count > 100 && !dead.length, dead);
done();
