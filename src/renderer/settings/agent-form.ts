// The form of an agent (Settings → Agents): a new one, a copy, one of yours or the project's to change, and one of the app
// or a plugin to read. It is drawn from what main read in the file (agents.open) and hands back the same fields
// (agents.save); main writes only what changed.

import type { AgentDraft, AgentOpened, AgentTarget } from '../../shared/agents';
import type { AgentInfo, PermissionMode } from '../../shared/types';
import { allProviders, MODES } from '../bars/index.js';
import { h } from '../dom.js';
import { projectName, tilde } from '../home.js';
import type { AgentModelLists } from './agent-models.js';
import type { Ctx } from './ctx.js';
import { formField, formPanel, type FormPanel, whoseField } from './form.js';
import { cutId, fileModelChoices, modelForScope } from './models-model.js';
import { picker, type Picker } from './picker.js';
import { button, note, selectControl, switchControl, textControl } from './ui.js';

/** From the tightest to the loosest, as main's permissions/modes.ts has them */
export const MODE_ORDER: PermissionMode[] = ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'];
/** The tools that look and change nothing, in the words files use */
const READING = 'Read, Grep, Glob, WebFetch, WebSearch';

const NEW: AgentOpened = { name: '', description: '', instructions: '', tools: '', model: '', mode: '', worktree: false, also: [], raw: '' };

/** What the form holds, and whose file it is for */
export type AgentTyped = AgentDraft & { scope: 'user' | 'project' };

export interface AgentFormOptions {
  ctx: Ctx;
  /** The project on screen when it was opened, where one of a project's is written */
  folder: string;
  /** What was typed in it before a reload or a quit */
  typed?: AgentTyped;
  /** Keeps what it holds now; null: forgets it */
  onKeep(v: AgentTyped | null): void;
  lists: AgentModelLists;
  /** What it is for: `like` starts as a copy of `agent`; `read` shows it only */
  how: 'new' | 'copy' | 'edit' | 'read';
  agent?: AgentInfo;
  opened?: AgentOpened;
  /** The model picked for it in the list, which goes before its file's */
  picked?: string;
  onSaved(name: string, agents: AgentInfo[]): void;
  onClose(): void;
  onCopy(): void;
  onReveal(): void;
  /** Starts a session with it, once what was typed is saved */
  onTry(): void;
}

const names = (tools: string): string => tools.split(/[\s,]+/).filter(Boolean).map((t) => t.toLowerCase()).sort().join();
const listed = (words: string[]): string => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

export type AgentForm = FormPanel & { first: HTMLElement; model: Picker; folder: string; scope(): 'user' | 'project' };

export function agentForm(o: AgentFormOptions): AgentForm {
  const { ctx, how, agent } = o;
  /** The file as it was opened, and what the form starts with */
  const d: AgentOpened = { ...(o.opened ?? NEW) };
  const v: AgentDraft = { ...d, ...(how === 'copy' ? { name: copyName(agent!) } : {}), ...o.typed };
  const reads = how === 'read';
  const inPlace = how === 'edit' || reads;
  const from = agent?.source === 'plugin' ? `the plugin ${agent.name.split(':')[0]}` : 'the app';
  let scope: 'user' | 'project' = how === 'edit' ? (agent!.source as 'user' | 'project') : (o.typed?.scope ?? ctx.scope());

  const name = textControl({ value: v.name, placeholder: 'code-reviewer', mono: true, id: 'agent-form-name', width: 260, onCommit: () => undefined });
  // As high as its text, within bounds: a long one scrolls
  const area = (id: string, value: string, least: number, most: number, placeholder: string) => {
    const lines = value.split('\n').reduce((n, l) => n + 1 + Math.floor(l.length / 75), 0);
    const t = h('textarea', { class: 'sp-input', id, rows: Math.min(most, Math.max(least, lines)), placeholder });
    t.value = value;
    t.readOnly = reads;
    return t;
  };
  const when = area('agent-form-when', v.description, 2, 5, 'Reviews changed code for bugs and missing tests. Use it after an edit.');
  const text = area('agent-form-text', v.instructions, 6, 14, 'You review code. Read the diff, then the files around it. Report each problem with its file and line. Change nothing.');

  // ---------- Tools ----------
  type Which = 'all' | 'read' | 'some';
  let which: Which = !v.tools ? 'all' : names(v.tools) === names(READING) ? 'read' : 'some';
  const some = textControl({ value: which === 'some' ? v.tools : '', placeholder: 'Read, Edit, Bash', mono: true, id: 'agent-form-tools', width: 360, onCommit: () => undefined });
  const kinds = selectControl<Which>([{ value: 'all', label: 'All of them' }, { value: 'read', label: 'Only to read' }, { value: 'some', label: 'Only these' }], which, (v) => {
    which = v;
    follow();
    if (v === 'some') some.input.focus();
  }, 200);
  kinds.select.id = 'agent-form-which';
  const tools = formField('Tools', h('div', { class: 'sp-ff-stack' }, kinds, some));

  // ---------- Model ----------
  let model = v.model;
  const providers = () => allProviders(ctx.config()).map((p) => p.name);
  const pick = picker({
    id: 'agent-form-model',
    width: 260,
    popWidth: 400,
    label: 'Model',
    search: { placeholder: 'Search models' },
    list: (q) => {
      const { items, more } = fileModelChoices(model, o.lists.groups(), q, scope === 'project');
      return { items, foot: o.lists.foot(more), empty: 'No model matches.' };
    },
    onPick: (v) => {
      model = v;
      showModel();
      // (a picker is no field, so the form does not hear of it)
      form.dispatchEvent(new Event('input'));
    },
  });
  pick.button.addEventListener('click', () => pick.isOpen() && o.lists.ask());
  const showModel = () => pick.show(model ? cutId(modelForScope(model, providers(), true), 34) : 'Same as the session', { title: model || 'The model of the session that starts it' });

  // ---------- Permission mode, worktree, whose ----------
  let mode = v.mode;
  const modes = selectControl<PermissionMode | ''>([{ value: '', label: 'Same as the session' }, ...MODE_ORDER.map((m) => ({ value: m, label: MODES[m].label }))], mode, (v) => {
    mode = v;
    follow();
  }, 200);
  modes.select.id = 'agent-form-mode';
  modes.refuse(ctx.managed()?.modes ?? {});
  const modeField = formField('Permission mode', modes);
  const apart = switchControl(v.worktree, () => undefined);
  apart.id = 'agent-form-worktree';
  const whose = whoseField(scope, o.folder, (v) => {
    scope = v;
    model = modelForScope(model, providers(), v === 'project');
    showModel();
  });

  function follow(): void {
    some.hidden = which !== 'some';
    tools.setHint(which === 'some' ? 'By name, as in Settings → Tools; Claude Code’s names work too.' : which === 'read' ? 'Files and the web. It cannot change anything.' : '');
    modeField.setHint(mode ? `${MODES[mode].hint}.` : '');
  }
  follow();
  showModel();

  const value = (): AgentDraft => ({ name: name.input.value, description: when.value, instructions: text.value, tools: which === 'all' ? '' : which === 'read' ? (names(d.tools) === names(READING) ? d.tools : READING) : some.input.value, model, mode, worktree: apart.checked });
  const to = (): AgentTarget => (how === 'edit' ? { edit: agent!.name, was: d.raw } : { scope, ...(how === 'copy' ? { like: agent!.name } : {}) });

  const form = formPanel(
    {
      label: how === 'new' ? 'New agent' : how === 'copy' ? `Copy of ${agent!.name}` : agent!.name,
      id: 'agent-form',
      plain: inPlace,
      ...(reads ? {} : { save: how === 'edit' ? 'Save' : 'Create' }),
      aside: [
        button('Try it', () => o.onTry(), { icon: 'play', aria: `Try ${agent && inPlace ? agent.name : 'it'} in a new session` }),
        ...(inPlace ? [button('Copy', () => o.onCopy(), { icon: 'copy', aria: `Copy ${agent!.name}` })] : []),
        ...(inPlace && agent!.path ? [button('Show file', () => o.onReveal(), { icon: 'folder', aria: `Show the file of ${agent!.name}` })] : []),
      ],
      async onSave() {
        const saved = await ctx.call('agents.save', value(), to(), o.folder);
        o.onSaved(saved.name, saved.agents);
      },
      onCancel: () => o.onClose(),
      confirm: ctx.confirm,
      ...(reads ? {} : { draft: { keep: () => o.onKeep({ ...value(), scope }), drop: () => o.onKeep(null), typed: Boolean(o.typed) } }),
    },
    ...(reads ? [note(agent?.shared ? 'Yours in every space. Copy it to have one of this space alone, or change it outside this space.' : `Comes with ${from}. Copy it to change it.`)] : []),
    formField('Name', name, how === 'copy' ? (agent!.source === 'builtin' ? 'With the same name, yours is used in its place.' : `A copy of ${agent!.name}.`) : ''),
    formField('When to use it', when, reads ? '' : 'An agent reads only this to decide whether to start it. Without it, only you can.'),
    formField('Instructions', text),
    tools,
    formField('Model', pick.el, o.picked && inPlace ? 'You picked another one for it in the list, which goes first.' : ''),
    modeField,
    formField('Own worktree', apart, 'It works on a copy of the last commit, which you merge.'),
    ...(inPlace ? (scope === 'project' && !reads ? [formField('For', h('div', { class: 'sp-ff-text', title: tilde(o.folder) }, projectName(o.folder)))] : []) : [whose]),
    ...(d.also.length && !reads ? [note(`Its file also sets ${listed(d.also)}. That stays.`)] : []),
  ) as AgentForm;
  form.classList.add('sp-agent-form');
  form.first = name.input;
  form.model = pick;
  form.folder = o.folder;
  form.scope = () => scope;
  if (reads) {
    name.input.readOnly = some.input.readOnly = true;
    for (const c of [kinds.select, modes.select, apart]) c.disabled = true;
    pick.disable(true);
  }
  return form;
}

/** The app's own keeps its name, since yours goes before it; a plugin's loses the plugin's; another gets a new one */
function copyName(a: AgentInfo): string {
  return a.source === 'builtin' ? a.name : a.source === 'plugin' ? a.name.split(':').pop()! : `${a.name}-copy`;
}
