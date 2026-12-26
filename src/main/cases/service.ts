// What the window and `silo cases` both do with cases: which there are and how each did last, which can run here, and one
// run of them at a time.

import type { CaseColumn, CaseListed, CaseOutcome, CasesResult, CaseState, CaseTry } from '../../shared/cases';
import type { AppConfig } from '../../shared/types';
import type { App } from '../app';
import { didYouMean, onMachine, projectFolder } from '../platform';
import { providerNames, resolveProvider, withModel } from '../providers';
import { agreed, type CaseFile, loadCases, withAgreed } from './files';
import { type ReadyCase, readyCase } from './here';
import { casesRoot, lastOf, stateOf } from './results';
import { type CasesPlan, runCases } from './runner';
import { switchedOff } from './terminal';

/** From worst to best */
const ORDER: CaseState[] = ['failed', 'some', 'not run', 'passed'];

const worstFirst = <T extends { outcome: CaseOutcome }>(of: readonly T[]): T[] => [...of].sort((a, b) => ORDER.indexOf(stateOf(a.outcome)) - ORDER.indexOf(stateOf(b.outcome)));

/** The cases that can run here, those that cannot, and what nobody agreed to yet */
export interface Looked {
  ready: ReadyCase[];
  broken: CasesResult['broken'];
}

export class Cases {
  constructor(private readonly app: App) {}

  get root(): string {
    return casesRoot(this.app.userData);
  }

  files(cwd: string): CaseFile[] {
    return loadCases(cwd);
  }

  /** The cases of these names, all without one; or why not */
  named(cwd: string, names: readonly string[]): { files: CaseFile[] } | { error: string } {
    const all = this.files(cwd);
    const found: CaseFile[] = [];
    for (const name of names) {
      const f = all.find((c) => c.info.name.toLowerCase() === name.replace(/\.md$/i, '').toLowerCase());
      if (!f) return { error: `There is no case "${name}" here.${didYouMean(name, all.map((c) => c.info.name)) || (all.length ? ` There are: ${all.map((c) => c.info.name).join(', ')}.` : '')}` };
      if (!found.includes(f)) found.push(f);
    }
    return { files: names.length ? found : all };
  }

  look(cwd: string, files: readonly CaseFile[], cfg: AppConfig = this.app.configIn(cwd)): Looked {
    const out: Looked = { ready: [], broken: [] };
    for (const f of files) {
      const r = readyCase(this.app, cwd, f, cfg);
      if ('problems' in r) out.broken.push({ case: f.info.name, file: f.info.file, problems: r.problems });
      else out.ready.push(r);
    }
    return out;
  }

  /** The user agrees to the scripts of these, as they are now */
  agree(cwd: string, files: readonly CaseFile[]): void {
    if (files.some((f) => !agreed(this.app.config(), cwd, f))) this.app.updateConfig((c) => withAgreed(c, cwd, files));
  }

  /** What a case did when it ran last, a try each; of the models it ran with, the one that did worst first */
  last(cwd: string, name: string): { result: CasesResult; tries: { column: CaseColumn; outcome: CaseOutcome; t: CaseTry }[] } | null {
    const l = lastOf(this.root, projectFolder(cwd), [name]).get(name);
    return l ? { result: l.result, tries: worstFirst(l.outcomes).flatMap(({ column, outcome }) => outcome.tries.map((t) => ({ column, outcome, t }))) } : null;
  }

  /** Each case with how it did when it ran last */
  list(cwd: string, cfg?: AppConfig): CaseListed[] {
    const files = this.files(cwd);
    const broken = new Map(this.look(cwd, files, cfg).broken.map((b) => [b.case, b.problems]));
    const last = lastOf(this.root, projectFolder(cwd), files.map((f) => f.info.name));
    return files.map(({ info, hash }): CaseListed => {
      const l = last.get(info.name);
      const worst = l && worstFirst(l.outcomes)[0].outcome;
      const runs = info.flow ? `flow ${info.flow}` : info.agent ? `agent ${info.agent}` : undefined;
      const why = worst?.tries.find((t) => t.state !== 'passed')?.why;
      const off = worst ? switchedOff(worst).length : 0;
      return {
        name: info.name,
        file: info.file,
        source: info.source,
        tries: info.tries,
        ...(runs ? { runs } : {}),
        critical: info.critical,
        problems: broken.get(info.name) ?? [],
        ...(l && worst ? { last: { at: l.result.at, id: l.result.id, state: stateOf(worst), passed: worst.tries.filter((t) => t.state === 'passed').length, tries: worst.tries.length, ...(why ? { why } : {}), ...(worst.hash !== hash ? { edited: true as const } : {}), ...(off ? { off } : {}) } } : {}),
      };
    });
  }

  run(plan: Omit<CasesPlan, 'root'>, signal: AbortSignal): ReturnType<typeof runCases> {
    return runCases({ ...plan, root: this.root }, signal);
  }
}

/** Cases run in copies of a project on this computer */
export const elsewhere = (cwd: string): string => (onMachine(cwd) ? 'This project is on another machine. Cases run in copies of a project on this computer.' : '');

/** The organisation does not allow it */
export class NotAllowed extends Error {}

/** A column for each model, `<provider>:<model>` or the model of the provider in use; without one, how things stand. Throws an Error for one that cannot be used. */
export function columnsFor(cfg: AppConfig, models: readonly string[]): Omit<CaseColumn, 'outcomes'>[] {
  const known = providerNames(cfg);
  return (models.length ? models : ['']).map((said) => {
    const at = said.indexOf(':');
    const named = at > 0 && known.includes(said.slice(0, at)) ? said.slice(0, at) : undefined;
    const model = named ? said.slice(at + 1) : said;
    const provider = named ?? cfg.provider;
    const p = resolveProvider(model ? withModel({ ...cfg, provider }, provider, model) : { ...cfg, provider });
    if (p.refused) throw new NotAllowed(p.refused);
    if (p.error) throw new Error(p.error);
    if (!p.model) throw new Error(`No model is set for ${p.label}.`);
    return { name: said || p.model, provider, model: p.model };
  });
}
