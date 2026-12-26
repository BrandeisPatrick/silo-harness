// A new plugin's folder, for the one who makes it (silo plugin new): the few files a whole setup starts from, each of
// which says what goes there. It installs as it is.

import fs from 'node:fs';
import path from 'node:path';
import type { PluginNeed } from '../../shared/plugins';
import { tilde } from '../platform';
import { isPluginName, LOCAL, PluginError } from '../workspace';
import type { FromProject } from './from-project';
import type { Plugins } from './service';
import { parseSource } from './source';

const SCHEMA = 'https://brandeispatrick.github.io/silo-harness/settings.schema.json';

/** "Acme Setup" → "acme-setup"; '' when nothing of it can be a name */
const nameFrom = (folder: string): string => folder.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 64).replace(/[^a-z0-9]+$/, '');

/** The plugin a link leads to, as a new one names it: its name, its version and up, and the link */
export async function needOf(svc: Plugins, link: string): Promise<PluginNeed> {
  const src = parseSource(link);
  if (src.kind === 'folder') throw new PluginError(`${tilde(src.url)} is a folder of this Mac, where nobody else can get it. Give the Git link of the plugin it builds on.`);
  const got = await svc.fetch(link);
  if ('catalog' in got) {
    svc.cancel(got.catalog.token);
    throw new PluginError(`${got.catalog.source} holds several plugins (${got.catalog.plugins.map((p) => p.name).slice(0, 8).join(', ')}). Give the link of the folder of one of them.`);
  }
  const { name, version, token } = got.review;
  svc.cancel(token);
  return { name, ...(/^\d+\.\d+\.\d+/.test(version) ? { version: `^${version}` } : {}), source: link.trim() };
}

/** Writes the folder, which must be empty or not there yet. `from`: what it brings of a project, in the place of the examples. Gives the files, by their paths in it. */
export function newPlugin(dir: string, need?: PluginNeed, from?: FromProject): { name: string; files: string[] } {
  const name = nameFrom(path.basename(path.resolve(dir)));
  if (!isPluginName(name)) throw new PluginError(`"${path.basename(dir)}" gives the plugin no name: use letters, digits and "-" in the folder's name.`);
  if (name === LOCAL) throw new PluginError(`A plugin cannot be named "${LOCAL}". Give the folder another name.`);
  if (need?.name === name) throw new PluginError(`The plugin it builds on is named "${name}" too. Give the folder another name.`);
  const st = fs.statSync(dir, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new PluginError(`${tilde(dir)} is a file.`);
  if (st && fs.readdirSync(dir).some((f) => f !== '.git' && f !== '.DS_Store')) throw new PluginError(`${tilde(dir)} is not empty. Give a folder that is new.`);
  const manifest = { name, version: '0.1.0', description: 'What this setup is for, in a sentence.', ...(need ? { dependencies: [need] } : {}) };
  if (from) {
    write(dir, '.claude-plugin/plugin.json', manifest);
    write(dir, 'README.md', `# ${name}\n\nInstall it: \`silo plugin install <the Git link of this folder>\`\n\n${from.files.filter((f) => /^(?:flows|agents|commands|cases)\/.*\.md$|^skills\/[^/]+\/SKILL\.md$|^(?:settings|hooks\/hooks)\.json$/.test(f.file)).map((f) => `- \`${f.file}\``).join('\n')}\n\nWrite here what each is for, and what a project needs that uses it.\n\nBefore you push: \`silo plugin check .\`, and \`silo cases\` where it is installed.\n`);
    for (const f of from.files) write(dir, f.file, f.data, f.mode);
    return { name, files: ['.claude-plugin/plugin.json', 'README.md', ...from.files.map((f) => f.file)] };
  }
  const files: Record<string, unknown> = {
    '.claude-plugin/plugin.json': manifest,
    'settings.json': { $schema: SCHEMA, permissions: { deny: ['Read(**/.env)'] } },
    'INSTRUCTIONS.md': '- Say what you changed and how you checked it.\n',
    'skills/hello/SKILL.md': `---\nname: hello\ndescription: Says what this setup is for. Use it when somebody asks what ${name} does.\n---\n\nSay in two sentences what the plugin ${name} sets up. Replace this skill with one of your own.\n`,
    'README.md': `# ${name}\n\nInstall it: \`silo plugin install <the Git link of this folder>\`\n\n- \`settings.json\`: settings for everyone who installs it. Their own go over them.\n- \`INSTRUCTIONS.md\`: what every session is told, beside the project's own files. Keep it short.\n- \`prompts/<part>.md\`: a part of the system prompt in your words.\n- \`skills/\`, \`agents/\`, \`flows/\`, \`hooks/hooks.json\`, \`.mcp.json\`: what else it brings.\n- \`cases/\`: examples that show it works; \`silo cases\` tries them.\n\nBefore you push: \`silo plugin check .\`\n`,
  };
  for (const [f, content] of Object.entries(files)) write(dir, f, content);
  return { name, files: Object.keys(files) };
}

function write(dir: string, file: string, content: unknown, mode = 0o644): void {
  const at = path.join(dir, file);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, typeof content === 'string' || Buffer.isBuffer(content) ? content : `${JSON.stringify(content, null, 2)}\n`, { flag: 'wx', mode });
}
