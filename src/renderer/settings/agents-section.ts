// Settings → Agents: the custom agents of the project, the user, the plugins and the app (docs/agents.md), each with the
// model it runs on, a switch, and what is wrong with its file. A click opens the form (agent-form.ts) under the row; New
// agent and Copy open it at the top. One form at a time, and it stays while the list is read again.

import type { AgentOpened } from '../../shared/agents';
import type { AgentInfo, PermissionMode } from '../../shared/types';
import { allProviders, MODES } from '../bars/index.js';
import { dirname, h } from '../dom.js';
import { projectName } from '../home.js';
import { icon } from '../icons.js';
import { type AgentForm, agentForm, type AgentFormOptions, type AgentTyped, MODE_ORDER } from './agent-form.js';
import { agentModelLists } from './agent-models.js';
import type { Ctx, Section } from './ctx.js';
import { firstSentence } from './feature-sections.js';
import { kept } from './form.js';
import { parseInteger, SUB_SESSION_LIMITS } from './model.js';
import { agentModelChoices, agentModelWords, cutId } from './models-model.js';
import { picker, type Picker } from './picker.js';
import { advanced, button, card, iconButton, labelControls, note, redraw, row, sectionTitle, switchControl, type Row } from './ui.js';

const GROUPS: { source: AgentInfo['source']; title: string }[] = [
  { source: 'project', title: 'This project' },
  { source: 'user', title: 'Yours' },
  { source: 'plugin', title: 'From plugins' },
  { source: 'builtin', title: 'Built-in' },
];

/** A form that was typed in, as it is kept over a reload */
interface Unsaved {
  how: AgentFormOptions['how'];
  agent?: AgentInfo;
  opened?: AgentOpened;
  folder: string;
  typed: AgentTyped;
}

interface AgentRow {
  agent: AgentInfo;
  row: Row;
  open: HTMLButtonElement;
  input: HTMLInputElement;
  model: Picker;
  /** "sonnet not found, uses mock-model" */
  missing: HTMLElement;
}

export function agentsSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Agents'));
  const add = button('New agent', () => showForm('new'), { icon: 'plus' });
  add.id = 'agents-new';
  const folderBtn = button('Open agents folder', () => void ctx.call('app.reveal', 'agents').catch((err) => tools.problem(ctx.cleanError(err))), { icon: 'folder' });
  const tools = row({ id: 'agents-folder', title: 'New agent', keywords: 'custom agents subagents new create add edit copy folder path where .claude/agents open reveal', bare: true }, h('div', { class: 'sp-actions' }, add, folderBtn));
  tools.el.classList.add('sp-toolbar-row');
  const formEl = h('div', { class: 'sp-form-top' });
  const listEl = h('div', {});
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
  el.append(tools.el, formEl, listEl, advanced('agents', card('Sub-sessions', mode, ...limits)));

  let rows: AgentRow[] = [];
  let missing: Record<string, string> = {};
  /** The open form: `at` is the name of the agent whose row it is under, or '' at the top */
  let form: { el: AgentForm; at: string } | null = null;
  /** The name of the one that was saved last */
  let saved = '';
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const off = (): string[] => ctx.config().agentsOff ?? [];
  const lists = agentModelLists(ctx, () => {
    for (const m of [...rows.map((r) => r.model), ...(form ? [form.el.model] : [])]) if (m.isOpen()) m.refresh();
  });

  // ---------- The model of each ----------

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
        const { items, more } = agentModelChoices(a.model, pickedFor(a.name), lists.groups(), q);
        return { items, foot: lists.foot(more), empty: 'No model matches.' };
      },
      onPick: (value) => {
        const rest = Object.fromEntries(Object.entries(ctx.config().agentModels ?? {}).filter(([k]) => !same(k, a.name)));
        void ctx.save(r(), 'agentModels', value ? { ...rest, [a.name]: value } : rest).then(() => {
          sync();
          void askMissing();
        });
      },
    });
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

  /** The switches and the pickers follow the config; a settings.json that sets either locks it */
  function sync(): void {
    const lockOff = ctx.ownerOf('agentsOff');
    const lockModel = ctx.ownerOf('agentModels');
    const labels = new Map(allProviders(ctx.config()).map((p) => [p.name, p.label]));
    for (const { agent, row: r, input, model } of rows) {
      input.checked = !off().some((n) => same(n, agent.name));
      // (one an organisation turned off stays off, whoever's list the others are in)
      const held = (ctx.managed()?.lists?.agentsOff ?? []).some((n) => same(n, agent.name));
      input.disabled = lockOff !== null || held;
      r.el.classList.toggle('sp-off', !input.checked);
      const words = agentModelWords(agent.model, pickedFor(agent.name), labels);
      model.show(cutId(words.label, 24), { title: words.title });
      model.disable(lockModel !== null);
      r.control.querySelectorAll(':scope > .sp-lock').forEach((x) => x.remove());
      if (lockModel) model.el.before(ctx.lock(lockModel));
      ctx.markPlugin(r, `agentModels.${agent.name}`, 'Its model');
      if (lockOff || held) input.before(ctx.lock(held ? 'managed' : lockOff!));
    }
    // (one list for all of them: said once, above)
    ctx.markPlugin(tools, 'agentsOff', 'Which are off');
  }

  // ---------- The form ----------

  const unsaved = kept<Unsaved>('agent');
  const here = (): string => ctx.config().workingDirectory;
  const rowOf = (name: string) => rows.find((r) => same(r.agent.name, name));
  /** The row the open form is under. One of a project's is under none while another project is on screen, though that may have an agent of the same name */
  const formRow = () => (form?.at && (form.el.scope() === 'user' || form.el.folder === here()) ? rowOf(form.at) : undefined);

  function closeForm(): void {
    const at = form?.at ? formRow()?.open : add;
    form?.el.model.close();
    form?.el.remove();
    form = null;
    mark();
    at?.focus();
  }

  /** The row of the open form, or New agent's button, says that it is open */
  function mark(): void {
    add.disabled = form !== null && !form.at;
    for (const r of rows) {
      const its = r === formRow();
      r.row.el.classList.toggle('editing', its);
      r.open.setAttribute('aria-expanded', String(its));
    }
  }

  /** `left`: what was typed in one before a reload or a quit; it comes back where it was, and nothing moves to it */
  async function showForm(how: AgentFormOptions['how'], a?: AgentInfo, left?: Unsaved): Promise<void> {
    // What was typed in the one that is open is not thrown away by a click elsewhere
    if (form?.el.typed()) {
      form.el.problem('Save this one or cancel it first.');
      form.el.scrollIntoView({ block: 'nearest' });
      form.el.first.focus({ preventScroll: true });
      return;
    }
    try {
      const opened = left ? left.opened : a && (await ctx.call('agents.open', a.name));
      const folder = left?.folder ?? here();
      form?.el.remove();
      const box = agentForm({
        ctx,
        lists,
        how,
        agent: a,
        opened,
        picked: a && pickedFor(a.name),
        folder,
        typed: left?.typed,
        onKeep: (typed) => (typed ? unsaved.set({ how, agent: a, opened, folder, typed }) : unsaved.drop()),
        onClose: closeForm,
        onCopy: () => void showForm('copy', a),
        onReveal: () => void reveal(a!),
        onTry: () => void tryIt(box, a),
        onSaved(name, agents) {
          saved = name;
          form = null;
          box.remove();
          render(agents);
          void askMissing();
          const elsewhere = box.scope() === 'project' && folder !== here();
          tools.problem(elsewhere ? `${name} is saved in ${projectName(folder)}, which is not the project on screen.` : null);
          const r = elsewhere ? undefined : rowOf(name);
          r?.open.focus();
          r?.row.saved();
        },
      });
      form = { el: box, at: how === 'edit' || how === 'read' ? a!.name : '' };
      place();
      mark();
      if (left) return;
      (formRow()?.row.el ?? box).scrollIntoView({ block: 'start' });
      box.first.focus({ preventScroll: true });
    } catch (err) {
      (a && rowOf(a.name) ? rowOf(a.name)!.row : tools).problem(ctx.cleanError(err));
    }
  }

  function place(): void {
    if (!form) return;
    const r = formRow();
    // (its agent is gone from the list, or is another project's: what was typed is kept, at the top)
    if (r) r.row.el.after(form.el);
    else if (form.el.folder === here() || form.el.typed()) formEl.replaceChildren(form.el);
    else {
      form.el.remove();
      form = null;
    }
  }

  async function reveal(a: AgentInfo): Promise<void> {
    try {
      await window.oc.changes.openInEditor(dirname(a.path).replace(/\/$/, ''));
    } catch (err) {
      form?.el.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`);
    }
  }

  /** What was typed is saved first: a session runs as what is in the file */
  async function tryIt(box: AgentForm, a?: AgentInfo): Promise<void> {
    let name = form?.at || a?.name || '';
    if (!form?.at || box.typed()) {
      if (!(await box.store())) return;
      name = saved;
    }
    try {
      ctx.openSession(await ctx.call('agents.try', name, box.scope() === 'project' ? box.folder : undefined));
    } catch (err) {
      const message = ctx.cleanError(err);
      if (form) form.el.problem(message);
      else rowOf(name)?.row.problem(message);
    }
  }

  // ---------- The list ----------

  function agentRow(a: AgentInfo): AgentRow {
    const id = `agent-${a.source}-${a.name.replace(/[^a-z0-9-]+/gi, '_')}`;
    const r = row({ id, title: a.name, desc: firstSentence(a.description), keywords: `custom agent subagent model tools edit copy try ${a.description}` });
    const model = modelPicker(a, id, () => r);
    model.button.addEventListener('click', () => model.isOpen() && lists.ask());
    const yours = (a.source === 'user' && !a.shared) || a.source === 'project';
    const toggle = () => (formRow()?.agent === a && !form!.el.typed() ? closeForm() : void showForm(yours ? 'edit' : 'read', a));
    const open = iconButton(yours ? 'pencil' : 'eye', `${yours ? 'Edit' : 'Show'} ${a.name}`, toggle);
    const input = switchControl(true, (on) => {
      const rest = off().filter((n) => !same(n, a.name));
      void ctx.save(r, 'agentsOff', on ? rest : [...rest, a.name]).then(sync);
    });
    r.control.append(model.el, open, input);
    labelControls(input, r.titleId, r.descEl.id);
    r.el.classList.add('sp-agent');
    if (a.path) r.el.title = a.path;
    r.el.querySelector('.sp-row-text')!.addEventListener('click', toggle);
    const gone = h('div', { class: 'sp-agent-missing', hidden: true });
    r.descEl.after(gone);
    if (a.problems.length) {
      r.problem(a.problems.join('\n'));
      r.el.querySelector<HTMLElement>('.sp-problem span')?.style.setProperty('white-space', 'pre-line');
    }
    return { agent: a, row: r, open, input, model, missing: gone };
  }

  function render(agents: AgentInfo[]): void {
    for (const r of rows) r.model.close();
    rows = agents.map(agentRow);
    redraw(listEl, () => {
      listEl.replaceChildren(
        ...GROUPS.flatMap((g) => {
          const its = rows.filter((r) => r.agent.source === g.source);
          return its.length ? [card(g.title, ...its.map((r) => r.row))] : [];
        }),
      );
      // (an open form goes back in as it was)
      place();
      // (what it adds to a row is there before the focus looks for its control again)
      sync();
    });
    mark();
    showMissing();
    ctx.refreshSearch();
  }

  return {
    id: 'agents',
    el,
    async load() {
      try {
        render(await ctx.call('agents.list'));
        void askMissing();
        const left = form ? null : unsaved.get();
        if (left && (left.typed.scope === 'user' || left.folder === here())) await showForm(left.how, left.agent, left);
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        listEl.replaceChildren(note(`Couldn't list the agents: ${ctx.cleanError(err)}`, 'error'));
      }
      return 'ok';
    },
    sync,
    closed() {
      for (const r of rows) r.model.close();
      form?.el.model.close();
    },
  };
}
