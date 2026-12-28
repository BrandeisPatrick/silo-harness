// The flow of a project or a plugin names commands and agents that somebody else may have written. Before its first
// start, and after each change of it or of an agent it names, the user sees what it runs and agrees. The hash of that is in
// config.flowsTrusted, and its text in <userData>/flows-agreed, so that after a change they see what is different.

import fs from 'node:fs';
import path from 'node:path';
import type { FlowChange } from '../../shared/flows';
import type { App } from '../app';
import { trustKey } from '../config';
import { isRecord, readJson, writeJsonAtomic } from '../platform';
import { changeOf } from './change';
import { bareName, type FlowFile, type FlowText, hashOf, readFlow } from './files';

/** Where the answer is kept: by project, and for a plugin's flow once for all of them */
const keyOf = (cwd: string, f: FlowFile): string => (f.info.source === 'plugin' ? 'plugins' : trustKey(cwd));

/** Who brought it, for the sentence that asks */
export const cameWith = (f: FlowFile): string => (f.elsewhere ? 'is a file of another folder' : `came with ${f.info.plugin ? `the plugin ${f.info.plugin}` : 'this project'}`);

/** … under which name there: a plugin's by its plugin's too, since two plugins may have one of a name. The bare one is from before. */
const agreedAs = ({ info: { plugin, name } }: FlowFile): string[] => (plugin ? [`${plugin}:${bareName(name)}`, bareName(name)] : [bareName(name)]);

/** The hash they agreed to before */
const agreedTo = (app: App, cwd: string, f: FlowFile): string[] => agreedAs(f).flatMap((n) => app.config().flowsTrusted?.[keyOf(cwd, f)]?.[n] ?? []);

/** The user has seen what this flow runs, as it is now. Their own files need no question. */
export function agreed(app: App, cwd: string, f: FlowFile): boolean {
  return f.info.source === 'user' || agreedTo(app, cwd, f).includes(f.hash);
}

/** For those who start flows while nobody looks: why this one does not start, and how to agree to it. '': it may. */
export function toAgreeTo(app: App, cwd: string, f: FlowFile): string {
  if (agreed(app, cwd, f)) return '';
  const { name } = f.info;
  return `"${name}" ${cameWith(f)}, and ${agreedTo(app, cwd, f).length ? 'it changed since you agreed to what it runs' : 'you have not agreed yet to what it runs'}. Start it once yourself in this project: /flow ${name} shows what it runs, and asks.`;
}

export function agree(app: App, cwd: string, f: FlowFile): void {
  if (agreed(app, cwd, f)) return;
  const key = keyOf(cwd, f);
  const before = agreedTo(app, cwd, f);
  keepText(app, f);
  app.updateConfig((c) => ({ ...c, flowsTrusted: { ...c.flowsTrusted, [key]: { ...c.flowsTrusted?.[key], [agreedAs(f)[0]]: f.hash } } }));
  const used = new Set(Object.values(app.config().flowsTrusted ?? {}).flatMap((names) => Object.values(names)));
  for (const hash of before) if (!used.has(hash)) fs.rmSync(textFile(app, hash), { force: true });
}

// ---------- … and what is different since ----------

/** The text they agreed to, by its hash. Losing it loses only the comparison: the hash alone says what they agreed to */
const textFile = (app: App, hash: string): string => path.join(app.userData, 'flows-agreed', `${hash.replace(/\W/g, '').slice(0, 32)}.json`);

function keepText(app: App, f: FlowFile): void {
  try {
    fs.mkdirSync(path.join(app.userData, 'flows-agreed'), { recursive: true, mode: 0o700 });
    writeJsonAtomic(textFile(app, f.hash), { raw: f.raw, agents: f.agents, ...(f.of ? { root: f.of.root } : {}) }, { mode: 0o600 });
  } catch {
    /* the next change is shown without what it was before */
  }
}

/** What they agreed to under this hash, or null: it was not kept (an older version of the app), or somebody changed it */
function textAgreed(app: App, hash: string): (Pick<FlowText, 'raw' | 'agents'> & { root?: string }) | null {
  try {
    const kept = readJson(textFile(app, hash));
    if (!isRecord(kept) || typeof kept.raw !== 'string' || !Array.isArray(kept.agents)) return null;
    const agents = kept.agents.map((a) => ({ name: String(a?.name), raw: String(a?.raw) }));
    return hashOf({ raw: kept.raw, agents }) === hash ? { raw: kept.raw, agents, ...(typeof kept.root === 'string' && kept.root ? { root: kept.root } : {}) } : null;
  } catch {
    return null;
  }
}

/** A plugin's folder is another with each version: in a comparison it stands as the file has it */
const asWritten = (raw: string, root: string | undefined): string => (root ? raw.split(root).join('${CLAUDE_PLUGIN_ROOT}') : raw);

/**
 * What is different in a flow since they agreed to it: `changed`; `unknown` when they did, and the text of then is not
 * there. Neither: they never agreed to one of this name, or it is as it was.
 */
export function changedSince(app: App, cwd: string, f: FlowFile): { changed?: FlowChange; unknown?: true } {
  const hash = agreed(app, cwd, f) ? undefined : agreedTo(app, cwd, f)[0];
  if (!hash) return {};
  const was = textAgreed(app, hash);
  const changed = was && compared(app, cwd, { ...f, raw: asWritten(was.raw, was.root), agents: was.agents }, { ...f, raw: asWritten(f.raw, f.of?.root) });
  return changed ? { changed } : { unknown: true };
}

/**
 * What is different for somebody who says yes to `now`, which is written over `old`. A yes stands for all of the file, so it is
 * held against what they agreed to and not against what the file has become since; where they never did, the card says that
 * all of it is to be read (`open`).
 */
export function changeOver(app: App, cwd: string, old: FlowFile, now: FlowFile): { changed?: FlowChange; about?: string; open?: true } {
  const written = compared(app, cwd, old, now) ?? undefined;
  if (agreed(app, cwd, old)) return written ? { changed: written } : {};
  const { changed, unknown } = changedSince(app, cwd, now);
  if (changed) return { changed, about: 'The file had changed since you agreed to it. This is all that is different since then.' };
  return { ...(written ? { changed: written } : {}), about: unknown ? 'What it was when you agreed to it is not there any more, so read all of it.' : 'You have not agreed yet to what it ran before this change, so read all of it.', open: true };
}

function compared(app: App, cwd: string, old: FlowText, now: FlowFile): FlowChange | null {
  const [was, is] = [old, now].map((x) => ({ raw: x.raw, agents: x.agents, info: readFlow(app, cwd, x.raw, now.info.file, now.info.source, undefined, now.of).info }));
  return changeOf(was, is, path.basename(now.info.file));
}
