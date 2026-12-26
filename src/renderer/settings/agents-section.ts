// Settings → Agents: the custom agents of the project, the user, the plugins and the app (docs/agents.md), each with the
// model it runs on, a switch, and what is wrong with its file. A click opens the form (agent-form.ts) under the row; a new
// one, Copy and Import… open it at the top (parts-page.ts).

import type { AgentOpened } from '../../shared/agents';
import type { AgentInfo, PermissionMode } from '../../shared/types';
import { allProviders, MODE_ORDER, MODES } from '../bars/index.js';
import { dirname, h } from '../dom.js';
import { icon } from '../icons.js';
import { whoseOf } from '../widgets/index.js';
import { type AgentForm, agentForm, type AgentFormOptions, type AgentTyped } from './agent-form.js';
import { agentModelLists } from './agent-models.js';
import type { Ctx, Section } from './ctx.js';
import { kept } from './form.js';
import { parseInteger, SUB_SESSION_LIMITS } from './model.js';
import { agentModelChoices, agentModelWords, cutId, SESSION } from './models-model.js';
import { aside, offList, opener, partsPage, type Part } from './parts-page.js';
import { picker, type Picker } from './picker.js';
import { advanced, card, listDesc, note, row } from './ui.js';

interface AgentPart extends Part {
  agent: AgentInfo;
  /** What it runs on, unless that is the model of the session */
  model: HTMLElement;
  /** "sonnet not found, uses mock-model" */
  missing: HTMLElement;
}

/** A form that was typed in, as it is kept over a reload */
interface Unsaved {
  how: AgentFormOptions['how'];
  agent?: AgentInfo;
  opened?: AgentOpened;
  folder: string;
  typed: AgentTyped;
}

export function agentsSection(ctx: Ctx): Section {
  const page = partsPage(ctx, {
    id: 'agents',
    title: 'Agents',
    about: 'Workers a session can start, each with its own instructions, tools and model.',
    keywords: 'custom agent agents subagents edit copy folder path where .claude/agents',
    menu: () => [{ label: 'New agent…', icon: 'file-plus', run: () => showForm('new') }, { label: 'Import…', icon: 'download', run: () => void bring() }, page.folder('agents')],
  });
  const off = offList(ctx, 'agentsOff', page.top);
  const limits = SUB_SESSION_LIMITS.map(({ key, title, desc, most }) =>
    ctx.textField({ id: `subagents-${key}`, inputId: `subagents-${key}`, title, desc, keywords: 'sub-session subagent limit parallel concurrent nested depth', field: `subagents.${key}`, type: 'number', width: 72, parse: (t) => parseInteger(t, 1, most) }),
  );
  const mode = ctx.selectField<PermissionMode | ''>({
    id: 'subagents-mode',
    inputId: 'subagents-mode',
    title: 'Permission mode',
    desc: 'What they start in. From a session in Plan mode they plan too.',
    keywords: 'sub-session subagent permission mode default bypass auto accept edits plan ask',
    field: 'subagents.mode',
    width: 180,
    choices: [{ value: '', label: 'Same as the session' }, ...MODE_ORDER.map((m) => ({ value: m, label: MODES[m].label }))],
    read: (v) => MODE_ORDER.find((m) => m === v) ?? '',
    refused: () => ctx.managed()?.modes ?? {},
  });
  page.el.append(advanced('agents', card('Sub-sessions', mode, ...limits)));

  let rows: AgentPart[] = [];
  let missing: Record<string, string> = {};
  /** The model you picked for the agent whose form is open, beside the one of its file */
  let runsOn: { agent: AgentInfo; pick: Picker } | null = null;
  /** The name of the one that was saved last */
  let saved = '';
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const lists = agentModelLists(ctx, () => {
    for (const m of [runsOn?.pick, openForm()?.model]) if (m?.isOpen()) m.refresh();
  });
  const openForm = () => page.form()?.el as AgentForm | undefined;

  // ---------- The model of each ----------

  const pickedFor = (name: string): string => {
    const all = ctx.config().agentModels ?? {};
    const key = Object.keys(all).find((k) => same(k, name));
    return key === undefined ? '' : String(all[key] ?? '');
  };

  function modelPicker(a: AgentInfo): Picker {
    const pick = picker({
      id: `${rowId(a)}-model`,
      width: 260,
      popWidth: 400,
      label: `Model for ${a.name}`,
      search: { placeholder: 'Search models' },
      list: (q) => {
        const { items, more } = agentModelChoices(a.model, pickedFor(a.name), lists.groups(), q);
        return { items, foot: lists.foot(more), empty: 'No model matches.' };
      },
      onPick: (value) => {
        const rest = Object.fromEntries(Object.entries(ctx.config().agentModels ?? {}).filter(([k]) => !same(k, a.name)));
        const r = rowOf(a.name)?.row;
        if (r)
          void ctx.save(r, 'agentModels', value ? { ...rest, [a.name]: value } : rest).then(() => {
            sync();
            void askMissing();
          });
      },
    });
    pick.button.addEventListener('click', () => pick.isOpen() && lists.ask());
    return pick;
  }

  /** Which of them ask for a model that is not to be had: the provider is asked, so the list does not wait for it */
  async function askMissing(): Promise<void> {
    missing = await ctx.call('agents.missingModels').catch(() => ({}));
    showMissing();
  }
  function showMissing(): void {
    for (const r of rows) {
      const words = missing[r.agent.name] ?? '';
      r.missing.hidden = !words;
      r.missing.innerHTML = words ? icon('circle-alert', 13) : '';
      r.missing.append(h('span', {}, words));
    }
  }

  /** The switches and the models follow the config; a settings.json that sets either locks it */
  function sync(): void {
    off.sync();
    const labels = new Map(allProviders(ctx.config()).map((p) => [p.name, p.label]));
    const wordsOf = (a: AgentInfo) => agentModelWords(a.model, pickedFor(a.name), labels);
    for (const { agent, row: r, model } of rows) {
      const words = wordsOf(agent);
      model.hidden = words.label === SESSION;
      model.textContent = cutId(words.label, 34);
      model.title = words.title;
      ctx.markPlugin(r, `agentModels.${agent.name}`, 'Its model');
    }
    if (!runsOn) return;
    const { agent, pick } = runsOn;
    const words = wordsOf(agent);
    const owner = ctx.ownerOf('agentModels');
    pick.show(cutId(words.label, 34), { title: words.title });
    pick.disable(owner !== null);
    pick.el.parentElement?.querySelector(':scope > .sp-lock')?.remove();
    if (owner) pick.el.after(ctx.lock(owner));
  }

  // ---------- The form ----------

  const unsaved = kept<Unsaved>('agent');
  const here = (): string => ctx.config().workingDirectory;
  const rowOf = (name: string) => rows.find((r) => same(r.agent.name, name));

  /** `left`: what was typed in one before a reload or a quit */
  async function make(how: AgentFormOptions['how'], a?: AgentInfo, brought?: AgentOpened, left?: Unsaved): Promise<AgentForm> {
    const folder = left?.folder ?? here();
    const opened = left ? left.opened : (brought ?? (a && (await ctx.call('agents.open', a.name))));
    const own = a && (how === 'read' || (how === 'edit' && (a.source === 'project' || pickedFor(a.name)))) ? modelPicker(a) : undefined;
    const box = agentForm({
      ctx,
      lists,
      how,
      agent: a,
      opened,
      runsOn: own?.el,
      folder,
      typed: left?.typed,
      onKeep: (typed) => (typed ? unsaved.set({ how, agent: a, opened, folder, typed }) : unsaved.drop()),
      onClose: () => page.close(),
      onCopy: () => showForm('copy', a),
      onReveal: () => void reveal(a!),
      onTry: () => void tryIt(box),
      onSaved(name, agents) {
        saved = name;
        render(agents);
        page.saved(name);
        void askMissing();
      },
    });
    box.gone = () => {
      box.model.close();
      own?.close();
      if (runsOn?.pick === own) runsOn = null;
    };
    if (own) queueMicrotask(() => ((runsOn = { agent: a!, pick: own }), sync()));
    return box;
  }
  const showForm = (how: 'new' | 'copy', a?: AgentInfo, brought?: AgentOpened) => void page.open('', () => make(how, a, brought));

  async function bring(): Promise<void> {
    // (what is typed in an open one is not thrown away, so no file is asked for either)
    if (page.form()?.el.typed()) return showForm('new');
    try {
      const got = await ctx.call('agents.import');
      if (got) showForm('new', undefined, got);
    } catch (err) {
      page.say(ctx.cleanError(err), true);
    }
  }

  async function reveal(a: AgentInfo): Promise<void> {
    try {
      await window.oc.changes.openInEditor(dirname(a.path).replace(/\/$/, ''));
    } catch (err) {
      openForm()?.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`);
    }
  }

  /** What was typed is saved first: a session runs as what is in the file */
  async function tryIt(box: AgentForm): Promise<void> {
    const project = box.project?.();
    let name = page.form()?.key ?? '';
    if (!name || box.typed()) {
      if (!(await box.store())) return;
      name = saved;
    }
    try {
      ctx.openSession(await ctx.call('agents.try', name, project));
    } catch (err) {
      const message = ctx.cleanError(err);
      if (openForm()) openForm()!.problem(message);
      else rowOf(name)?.row.problem(message);
    }
  }

  // ---------- The list ----------

  const rowId = (a: AgentInfo) => `agent-${a.source}-${a.name.replace(/[^a-z0-9-]+/gi, '_')}`;

  function agentPart(a: AgentInfo): AgentPart {
    const r = row({ id: rowId(a), title: a.name, keywords: `custom agent subagent model tools edit copy try ${a.description}` });
    listDesc(r, a.description);
    const yours = (a.source === 'user' && !a.shared) || a.source === 'project';
    const open = opener(r, () => page.toggle(a.name, () => make(yours ? 'edit' : 'read', a)));
    off.add(a.name, r);
    if (a.path) r.el.querySelector<HTMLElement>('.sp-row-name')!.title = a.path;
    const gone = h('div', { class: 'sp-agent-missing', hidden: true });
    r.descEl.after(gone);
    if (a.problems.length) r.problem(a.problems.join('\n'));
    return { key: a.name, whose: whoseOf(a.source), agent: a, row: r, opener: open, model: aside(r, ''), missing: gone };
  }

  function render(agents: AgentInfo[]): void {
    off.clear();
    rows = agents.map(agentPart);
    page.draw(rows, 'No agents yet.', sync);
    showMissing();
  }

  async function reload(): Promise<void> {
    render(await ctx.call('agents.list'));
    void askMissing();
  }
  page.follow(reload);

  return {
    id: 'agents',
    el: page.el,
    async load() {
      try {
        await reload();
        const left = page.form() ? null : unsaved.get();
        if (left && (left.typed.scope === 'user' || left.folder === here())) await page.open(left.how === 'edit' ? left.agent!.name : '', () => make(left.how, left.agent, undefined, left), true);
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        page.list.replaceChildren(note(`Couldn't list the agents: ${ctx.cleanError(err)}`, 'error'));
      }
      return 'ok';
    },
    sync,
    closed() {
      runsOn?.pick.close();
      openForm()?.model.close();
      page.say('');
    },
  };
}
