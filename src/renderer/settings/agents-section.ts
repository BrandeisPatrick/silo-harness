// Settings → Agents: the custom agents of the project, the user and the plugins (docs/agents.md), each with the model it runs on, a
// switch, and what is wrong with its file.

import type { AgentInfo, AppConfig, PermissionMode } from '../../shared/types';
import type { ProviderCatalog } from '../../shared/providers';
import { allProviders, MODES } from '../bars/index.js';
import { dirname, h } from '../dom.js';
import type { Ctx, Section } from './ctx.js';
import { firstSentence } from './feature-sections.js';
import { parseInteger, SUB_SESSION_LIMITS } from './model.js';
import { type AgentModelGroup, agentModelChoices, agentModelWords, cutId, modelIds } from './models-model.js';
import { picker, type Picker } from './picker.js';
import { advanced, button, card, iconButton, labelControls, lockButton, note, row, sectionTitle, switchControl, type Row } from './ui.js';

/** From the tightest to the loosest, as main's permissions/modes.ts has them */
const MODE_ORDER: PermissionMode[] = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];
/** The providers' lists are asked for again when a picker opens this long after the last time */
const FRESH_MS = 2 * 60_000;
const GROUPS: { source: AgentInfo['source']; title: string }[] = [
  { source: 'project', title: 'This project' },
  { source: 'user', title: 'Yours' },
  { source: 'plugin', title: 'From plugins' },
];

interface AgentRow {
  agent: AgentInfo;
  row: Row;
  input: HTMLInputElement;
  model: Picker;
}

export function agentsSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Agents'));
  const folderBtn = button('Open agents folder', () => void ctx.call('app.reveal', 'agents').catch((err) => folderRow.problem(ctx.cleanError(err))), { icon: 'folder' });
  const folderRow = row({ id: 'agents-folder', title: 'Your agents folder', keywords: 'custom agents subagents folder path where .claude/agents open reveal', bare: true }, folderBtn);
  folderRow.el.classList.add('sp-toolbar-row');
  const listEl = h('div', {});
  const limits = SUB_SESSION_LIMITS.map(({ key, title, desc, most }) =>
    ctx.textField({ id: `subagents-${key}`, inputId: `subagents-${key}`, title, desc, keywords: 'sub-session subagent limit parallel concurrent nested depth', field: `subagents.${key}`, type: 'number', width: 72, parse: (t) => parseInteger(t, 1, most) }),
  );
  const mode = ctx.selectField({
    id: 'subagents-mode',
    inputId: 'subagents-mode',
    title: 'Permission mode',
    desc: 'What they start in. From a session in Plan mode they plan too.',
    keywords: 'sub-session subagent permission mode default bypass auto accept edits plan ask',
    field: 'subagents.mode',
    width: 180,
    choices: [{ value: '', label: 'Same as the session' }, ...MODE_ORDER.map((m) => ({ value: m, label: MODES[m].label }))],
    read: (v) => MODE_ORDER.find((m) => m === v) ?? '',
  });
  el.append(folderRow.el, listEl, advanced('agents', card('Sub-sessions', mode, ...limits)));

  const open = new Set<string>();
  let rows: AgentRow[] = [];
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const off = (): string[] => ctx.config().agentsOff ?? [];

  // ---------- The model of each ----------

  const catalogs = new Map<string, ProviderCatalog>();
  let askedAt = 0;
  let waiting = 0;
  /** Every usable provider's list, asked for when a picker opens; the pickers show what is there meanwhile */
  function askCatalogs(): void {
    if (Date.now() - askedAt < FRESH_MS) return;
    askedAt = Date.now();
    for (const p of allProviders(ctx.config())) {
      if (p.key === 'missing') continue;
      waiting++;
      void ctx
        .call('providers.catalog', p.name)
        .then((cat) => catalogs.set(p.name, cat), () => undefined)
        .then(() => {
          waiting--;
          for (const r of rows) r.model.refresh();
        });
    }
  }
  const groups = (cfg: AppConfig): AgentModelGroup[] => allProviders(cfg).filter((p) => p.key !== 'missing').map((p) => ({ name: p.name, label: p.label, models: modelIds(p, catalogs.get(p.name)) }));
  const pickedFor = (name: string): string => {
    const all = ctx.config().agentModels ?? {};
    const key = Object.keys(all).find((k) => same(k, name));
    return key === undefined ? '' : String(all[key] ?? '');
  };

  function modelPicker(a: AgentInfo, id: string, r: () => Row): Picker {
    return picker({
      id: `${id}-model`,
      width: 190,
      popWidth: 400,
      label: `Model for ${a.name}`,
      search: { placeholder: 'Search models' },
      list: (q) => {
        const { items, more } = agentModelChoices(a.model, pickedFor(a.name), groups(ctx.config()), q);
        return { items, foot: more ? `${more.toLocaleString('en-US')} more. Type to narrow.` : waiting ? 'Asking for the lists…' : '', empty: 'No model matches.' };
      },
      onPick: (value) => {
        const rest = Object.fromEntries(Object.entries(ctx.config().agentModels ?? {}).filter(([k]) => !same(k, a.name)));
        void ctx.save(r(), 'agentModels', value ? { ...rest, [a.name]: value } : rest).then(sync);
      },
    });
  }

  /** The switches and the pickers follow the config; a settings.json that sets either locks it */
  function sync(): void {
    const lockOff = ctx.ownerOf('agentsOff');
    const lockModel = ctx.ownerOf('agentModels');
    const labels = new Map(allProviders(ctx.config()).map((p) => [p.name, p.label]));
    for (const { agent, row: r, input, model } of rows) {
      input.checked = !off().some((n) => same(n, agent.name));
      input.disabled = lockOff !== null;
      r.el.classList.toggle('sp-off', !input.checked);
      const words = agentModelWords(agent.model, pickedFor(agent.name), labels);
      model.show(cutId(words.label, 24), { title: words.title });
      model.disable(lockModel !== null);
      r.control.querySelectorAll(':scope > .sp-lock').forEach((x) => x.remove());
      const lock = (owner: 'user' | 'project') => lockButton('', () => ctx.show('developer', { row: owner === 'project' ? 'file-project' : 'file-user' }));
      if (lockModel) model.el.before(lock(lockModel));
      if (lockOff) input.before(lock(lockOff));
    }
  }

  // ---------- The list ----------

  function agentRow(a: AgentInfo): AgentRow {
    const id = `agent-${a.source}-${a.name.replace(/[^a-z0-9-]+/gi, '_')}`;
    const r = row({ id, title: a.name, desc: firstSentence(a.description), keywords: `custom agent subagent model tools ${a.description}` });
    const model = modelPicker(a, id, () => r);
    model.button.addEventListener('click', () => model.isOpen() && askCatalogs());
    const reveal = iconButton('folder', `Reveal ${a.name}`, async () => {
      try {
        await window.oc.changes.openInEditor(dirname(a.path).replace(/\/$/, ''));
      } catch (err) {
        r.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`);
      }
    });
    const input = switchControl(true, (on) => {
      const rest = off().filter((n) => !same(n, a.name));
      void ctx.save(r, 'agentsOff', on ? rest : [...rest, a.name]).then(sync);
    });
    r.control.append(model.el, reveal, input);
    labelControls(input, r.titleId, r.descEl.id);
    r.el.classList.add('sp-skill');
    r.el.title = a.path;
    expandable(a, r, id);
    if (a.problems.length) {
      r.problem(a.problems.join('\n'));
      r.el.querySelector<HTMLElement>('.sp-problem span')?.style.setProperty('white-space', 'pre-line');
    }
    return { agent: a, row: r, input, model };
  }

  /** A click on the text opens the whole description and the tools */
  function expandable(a: AgentInfo, r: Row, id: string): void {
    const line = (label: string, values: string[]) => h('div', { class: 'sp-skill-fact' }, h('span', { class: 'sp-skill-label' }, label), h('span', { class: 'sp-skill-values' }, ...values.map((v) => h('code', {}, v))));
    const facts = [...(a.tools?.length ? [line('Tools', a.tools)] : []), ...(a.disallowedTools?.length ? [line('Without', a.disallowedTools)] : []), ...(a.mode ? [line('Mode', [MODES[a.mode].label])] : [])];
    if (a.description.trim() === firstSentence(a.description) && !facts.length) return;
    const full = h('div', { class: 'sp-skill-full', hidden: !open.has(id) }, h('div', {}, a.description), ...facts);
    r.descEl.after(full);
    const show = (on: boolean) => {
      full.hidden = !on;
      r.el.classList.toggle('open', on);
    };
    show(open.has(id));
    r.el.classList.add('sp-expandable');
    r.el.querySelector('.sp-row-text')!.addEventListener('click', () => {
      if (!open.delete(id)) open.add(id);
      show(open.has(id));
    });
  }

  function render(agents: AgentInfo[]): void {
    for (const r of rows) r.model.close();
    listEl.innerHTML = '';
    rows = agents.map(agentRow);
    for (const g of GROUPS) {
      const its = rows.filter((r) => r.agent.source === g.source);
      if (its.length) listEl.append(card(g.title, ...its.map((r) => r.row)));
    }
    if (!agents.length) listEl.append(note('No agents yet. An agent is a Markdown file in .claude/agents with a name, a description and instructions, and if wanted its own tools and model.'));
    sync();
    ctx.refreshSearch();
  }

  return {
    id: 'agents',
    el,
    async load() {
      try {
        render(await ctx.call('agents.list'));
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        listEl.innerHTML = '';
        listEl.append(note(`Couldn't list the agents: ${ctx.cleanError(err)}`, 'error'));
      }
      return 'ok';
    },
    sync,
    closed: () => rows.forEach((r) => r.model.close()),
  };
}
