// Customize → This project: a form under the row of each part that a project sets in its settings.json (the model, the
// tools, the rules, the limits, the window), with what a project may set of it and one line on what is yours alone. The
// main process checks and writes (config/project-form.ts); only the fields that were changed go into the file.

import type { ProjectFormId } from '../../shared/parts';
import type { ProjectForm } from '../../shared/settings-info';
import type { AppConfig, PermissionMode } from '../../shared/types';
import { allProviders, MODES } from '../bars/index.js';
import { h } from '../dom.js';
import { projectName, tilde } from '../home.js';
import { rpc } from '../rpc.js';
import { button, formField, type FormField, formPanel, type FormPanel, kept, MODEL_CALLS, note, selectControl, textControl, TOOL_ACTIVITY } from '../settings/index.js';
import type { ConfirmOptions } from '../side-pane/index.js';

export interface ProjectFormDeps {
  config(): AppConfig | null;
  confirm(o: ConfirmOptions): Promise<boolean>;
  /** Opens Settings at a section or a row */
  settings(target: string): void;
}

/** What a form holds, by field path; '' and [] for what the file is not to say */
type Values = Record<string, string | string[]>;

const THEMES = { light: 'Light', dark: 'Dark', system: 'System' };
const lines = (text: string): string[] => [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))];

/** The first letters small, as in the middle of a sentence */
const yoursOf = (words: string): string => `Same as yours (${words})`;

export async function openProjectForm(id: ProjectFormId, d: ProjectFormDeps, closed: (said?: string) => void): Promise<FormPanel | null> {
  const f = await rpc('settings.projectForm');
  if (!f) return null;
  const draft = kept<Values>(`project:${id}:${f.folder}`);
  const typed = draft.get();
  const was = (path: string): string | string[] => {
    const v = f.says[path];
    return Array.isArray(v) ? v.map(String) : v === undefined || v === null ? '' : String(v);
  };
  /** What a field starts with: what was typed and not saved, else what the file says */
  const at = (path: string): string => [typed?.[path] ?? was(path)].flat().join('\n');
  const yours = (path: string): string => String(f.yours[path] ?? '');

  const { fields, values } = FORMS[id](f, at, yours, d);
  /** The fields that say something else than the file */
  const changed = (): Record<string, unknown> => Object.fromEntries(Object.entries(values()).filter(([path, v]) => JSON.stringify(v) !== JSON.stringify(Array.isArray(v) ? [was(path)].flat().filter(Boolean) : was(path))));
  const waits = f.state === 'waits' ? [note('You have not approved this file as it is. What it says counts once you have.')] : [];

  return formPanel(
    {
      label: `${projectName(f.folder)}: ${id}`,
      id: 'project-form',
      plain: true,
      save: 'Save',
      aside: [
        ...(f.state === 'waits' ? [button('Review', () => d.settings('file-project'), { icon: 'shield-check' })] : []),
        ...(f.state === 'none' ? [] : [button('Open settings.json', () => void rpc('settings.open', 'project'), { icon: 'external-link' })]),
      ],
      async onSave() {
        if (f.error) throw new Error(`${f.error}. Put it right in your editor first.`);
        const now = changed();
        const off = now['tools.off'];
        const none = Array.isArray(off) && off.length ? await rpc('tools.unknown', off as string[]) : [];
        if (none.length) throw new Error(`There is no tool named ${none.join(', ')}. Settings → Tools has the names.`);
        const change = Object.fromEntries(Object.entries(now).map(([path, v]) => [path, NUMBERS.has(path) && v !== '' ? whole(path, String(v)) : v]));
        const { applied } = Object.keys(change).length ? await rpc('settings.saveProject', change, f.folder) : { applied: true };
        closed(applied ? '' : 'Saved. It counts once you approve the file: Settings → Developer.');
      },
      onCancel: () => closed(),
      confirm: d.confirm,
      draft: { keep: () => draft.set(values()), drop: draft.drop, typed: Boolean(typed) },
    },
    ...waits,
    ...fields,
    formField('For', h('div', { class: 'sp-ff-text', title: tilde(f.file) }, `${projectName(f.folder)}, for everyone who works in it`)),
  );
}

const NAMES: Record<string, string> = { maxTurns: MODEL_CALLS, goalMaxChecks: 'Checks of a goal' };
const NUMBERS = new Set(Object.keys(NAMES));
function whole(path: string, text: string): number {
  if (!/^\d+$/.test(text.trim()) || Number(text) < 1) throw new Error(`${NAMES[path]}: enter a whole number from 1.`);
  return Number(text);
}

type Form = (f: ProjectForm, at: (path: string) => string, yours: (path: string) => string, d: ProjectFormDeps) => { fields: (FormField | HTMLElement)[]; values(): Values };

const select = (id: string, choices: { value: string; label: string }[], value: string, onChange: () => void = () => undefined) => {
  const s = selectControl(choices, value, onChange, 260);
  s.select.id = `project-form-${id}`;
  return s;
};
const area = (id: string, value: string, placeholder: string) => {
  const t = h('textarea', { class: 'sp-input mono', id: `project-form-${id}`, rows: Math.min(8, Math.max(3, value.split('\n').length + 1)), placeholder, spellcheck: 'false' });
  t.value = value;
  return t;
};
const line = (id: string, value: string, placeholder: string, width = 260) => textControl({ value, placeholder, mono: true, id: `project-form-${id}`, width, onCommit: () => undefined });

const FORMS: Record<ProjectFormId, Form> = {
  model(f, at, yours, d) {
    const all = allProviders(d.config()!);
    const label = (name: string) => all.find((p) => p.name === name)?.label ?? name;
    const names = [...new Set([...all.map((p) => p.name), ...f.services, at('provider')])].filter(Boolean);
    const service = select('provider', [{ value: '', label: yoursOf(label(yours('provider'))) }, ...names.map((n) => ({ value: n, label: label(n) }))], at('provider'), () => follow());
    // The two built-in ones have a model that a project may set; an entry of yours is yours, with its model
    const models = { portkey: line('portkey-model', at('portkey.model'), yours('portkey.model') || 'gpt-5'), ollama: line('ollama-model', at('ollama.model'), yours('ollama.model') || 'qwen3:8b') };
    const model = formField('Model', h('div', { class: 'sp-ff-stack' }, models.portkey, models.ollama));
    const which = formField('Service', service);
    function follow(): void {
      const name = service.select.value || yours('provider');
      for (const [n, el] of Object.entries(models)) el.hidden = n !== name;
      model.el.hidden = !(name in models);
      model.setHint(yours(`${name}.model`) ? `Empty: yours, ${yours(`${name}.model`)}.` : '');
      which.setHint(name in models ? '' : f.services.includes(name) ? 'It comes with the file, with the model written there.' : 'It runs the model you chose for it in Settings → Models. A project cannot change a service of yours.');
    }
    follow();
    return {
      fields: [which, model, note('Keys and addresses stay yours alone.')],
      values: () => ({ provider: service.select.value, 'portkey.model': models.portkey.input.value.trim(), 'ollama.model': models.ollama.input.value.trim() }),
    };
  },
  tools(_f, at) {
    const off = area('tools', at('tools.off'), 'browser_*\nWebSearch');
    return {
      fields: [formField('Turned off', off, 'One a line: a name from Settings → Tools, or a pattern with *. They go beside those you turned off.'), note('A project can take tools away here. It cannot turn one on that you turned off.')],
      values: () => ({ 'tools.off': lines(off.value) }),
    };
  },
  permissions(_f, at, yours) {
    const order: PermissionMode[] = ['plan', 'ask', 'acceptEdits'];
    const own = yours('permissionMode') as PermissionMode;
    const mode = select('mode', [{ value: '', label: yoursOf(MODES[own]?.label ?? 'Ask') }, ...order.map((m) => ({ value: m, label: MODES[m].label }))], at('permissionMode'));
    const [ask, deny] = [area('ask', at('permissions.ask'), 'Bash(npm publish:*)'), area('deny', at('permissions.deny'), 'Read(./secrets/**)')];
    return {
      fields: [
        formField('Default mode', mode, 'Auto and Bypass run without asking, so only you can choose them.'),
        formField('Always ask', ask, 'One rule a line, written as in Settings → Permissions.'),
        formField('Never', deny, 'These rules hold at once, also before you approve the file. A project cannot allow anything.'),
      ],
      values: () => ({ permissionMode: mode.select.value, 'permissions.ask': lines(ask.value), 'permissions.deny': lines(deny.value) }),
    };
  },
  limits(_f, at, yours, d) {
    const [calls, checks] = [line('maxTurns', at('maxTurns'), yours('maxTurns'), 96), line('goalMaxChecks', at('goalMaxChecks'), yours('goalMaxChecks') || '25', 96)];
    return {
      fields: [
        formField(NAMES.maxTurns, calls, `Then it stops and asks. A project can only go below yours, ${yours('maxTurns')}.`),
        formField(NAMES.goalMaxChecks, checks, `How often a goal sends the agent back. Yours: ${yours('goalMaxChecks') || 25}.`),
        formField('Spending limit', h('div', { class: 'sp-ff-stack' }, h('div', { class: 'sp-ff-text' }, 'Yours alone, since you pay.'), button('Set yours', () => d.settings('limits-usd')))),
      ],
      values: () => ({ maxTurns: calls.input.value.trim(), goalMaxChecks: checks.input.value.trim() }),
    };
  },
  window(_f, at, yours) {
    const theme = select('theme', [{ value: '', label: yoursOf(THEMES[yours('theme') as keyof typeof THEMES] ?? 'System') }, ...Object.entries(THEMES).map(([value, label]) => ({ value, label }))], at('theme'));
    const own = TOOL_ACTIVITY.find((t) => t.value === yours('toolActivity')) ?? TOOL_ACTIVITY[0];
    const activity = select('toolActivity', [{ value: '', label: yoursOf(own.label) }, ...TOOL_ACTIVITY.map((t) => ({ value: String(t.value), label: t.label }))], at('toolActivity'));
    return {
      fields: [formField('Colour scheme', theme), formField('Tool activity', activity, 'How tool calls show in the chat.'), note('The wallpaper, the chat bar and the look of the conversation are yours alone.')],
      values: () => ({ theme: theme.select.value, toolActivity: activity.select.value }),
    };
  },
};
