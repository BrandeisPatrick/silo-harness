// Settings → Hooks: the commands and addresses that run before and after the agent acts (docs/hooks.md), each with when
// it runs, whose file it is in, how its last run went and a switch (hooksOff, in your own settings); a form that adds
// one to your settings.json or the project's; and the runs of this app session.

import type { HookEntryInfo, HookEvent, HookRunInfo, HooksInfo, NewHook } from '../../shared/hooks';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { projectName, tilde } from '../home.js';
import { onPush } from '../rpc.js';
import type { Ctx, Section } from './ctx.js';
import { formField, type FormPanel, formPanel, kept, whoseField } from './form.js';
import { HOOK_EVENTS, hookEntryLine, hookResult, hookRunLine } from './model.js';
import { button, card, cardAction, chip, iconButton, labelControls, note, redraw, row, sectionTitle, selectControl, switchControl, textControl, type Row } from './ui.js';

const WHOSE: Record<string, string> = { managed: 'Organisation', mod: 'Mod', plugin: 'Plugin', project: 'This project', user: 'Yours' };

export function hooksSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Hooks'), note('Your own commands, run when the agent does something: check a command before it runs, format a file after an edit.'));
  const add = button('Add hook', () => showForm(), { icon: 'plus' });
  add.id = 'hooks-add';
  const file = button('Open settings.json', () => void ctx.call('settings.open', 'user').catch((err) => tools.problem(ctx.cleanError(err))), { icon: 'file' });
  const tools = row({ id: 'hooks-open', title: 'Add hook', keywords: 'hooks settings.json edit add new change hook command PreToolUse PostToolUse Stop no hooks in effect', bare: true }, h('div', { class: 'sp-actions' }, add, file));
  tools.el.classList.add('sp-toolbar-row');
  const formEl = h('div', {});
  const listEl = h('div', {});
  const runsCard = card('Recent hook runs');
  el.append(tools.el, formEl, listEl, runsCard);

  let rows: { entry: HookEntryInfo; input: HTMLInputElement; row: Row }[] = [];
  const off = (): string[] => ctx.config().hooksOff ?? [];

  /** The switches follow the config; a settings.json that has the list locks them. An organisation's own hooks stay on, and what it does not allow or turned off stays off */
  function sync(): void {
    const theirs = ctx.managed()?.lists?.hooksOff ?? [];
    for (const { entry, input, row: r } of rows) {
      const held = entry.source === 'managed' || Boolean(entry.refused) || theirs.includes(entry.name);
      const owner = held ? 'managed' : ctx.ownerOf('hooksOff');
      input.checked = entry.source === 'managed' || (!entry.refused && !off().includes(entry.name));
      input.disabled = owner !== null;
      r.el.classList.toggle('sp-off', !input.checked);
      r.control.querySelector(':scope > .sp-lock')?.remove();
      if (owner) input.before(ctx.lock(owner));
    }
  }

  // ---------- The form ----------

  const unsaved = kept<Required<NewHook>>('hook');
  const here = (): string => ctx.config().workingDirectory;
  let form: { el: FormPanel; folder: string } | null = null;

  function closeForm(): void {
    form = null;
    add.disabled = false;
    formEl.replaceChildren();
  }

  /** `left`: what was typed in it before a reload or a quit */
  function showForm(left?: Required<NewHook>): void {
    add.disabled = true;
    const folder = left?.folder ?? here();
    let event: HookEvent = left?.event ?? 'PreToolUse';
    let scope = left?.scope ?? ctx.scope();
    const which = textControl({ value: left?.matcher ?? '', placeholder: 'All', mono: true, id: 'hook-matcher', width: 260, onCommit: () => undefined });
    const run = textControl({ value: left?.run ?? '', placeholder: './scripts/check.sh', mono: true, id: 'hook-run', width: 460, onCommit: () => undefined });
    const when = selectControl(HOOK_EVENTS.map((e) => ({ value: e.event, label: `${e.when} (${e.event})` })), event, (v) => {
      event = v;
      follow();
    }, 360);
    when.select.id = 'hook-event';
    const only = formField('Only for', which);
    const follow = () => {
      const e = HOOK_EVENTS.find((x) => x.event === event)!;
      only.el.hidden = !e.only;
      only.setHint(e.only ?? '');
    };
    follow();
    const value = (): Required<NewHook> => ({ event, matcher: only.el.hidden ? '' : which.input.value, run: run.input.value, scope, folder });
    const el = formPanel(
      {
        label: 'Add hook',
        id: 'hook-form',
        save: 'Add',
        confirm: ctx.confirm,
        draft: { keep: () => unsaved.set(value()), drop: unsaved.drop, typed: Boolean(left) },
        onCancel() {
          closeForm();
          add.focus();
        },
        async onSave() {
          const { info, applied } = await ctx.call('hooks.add', value());
          closeForm();
          add.focus();
          render(info);
          // It is not in the list when the project's file waits for a yes, or another project is on screen by now: said
          const name = projectName(folder);
          const elsewhere = scope === 'project' && folder !== here();
          tools.problem(applied ? (elsewhere ? `Written to the settings.json of ${name}, which is not the project on screen.` : null) : `Written to the settings.json of ${name}. It runs once you apply that file, in ${elsewhere ? 'that project’s ' : ''}Developer.`);
        },
      },
      formField('When', when),
      only,
      formField('Command', run, 'Or an http address. It is given what happens as JSON; a command that exits with 2 stops it.'),
      whoseField(scope, folder, (v) => (scope = v)),
    );
    form = { el, folder };
    formEl.replaceChildren(el);
    if (!left) when.select.focus();
  }

  // ---------- The list ----------

  function hookRow(e: HookEntryInfo, i: number, last: HookRunInfo | undefined): HTMLElement {
    const line = hookEntryLine(e, tilde);
    const r = row({ id: `hook-${e.event}-${i}`, title: e.command, desc: line, keywords: `hook ${e.event} ${e.matcher} ${e.type} ${e.sourceLabel}` });
    r.el.classList.add('sp-hook');
    r.el.querySelector('.sp-row-name')?.classList.add('sp-hook-cmd');
    r.el.querySelector('.sp-row-title')?.append(chip(WHOSE[e.source] ?? e.source, e.source === 'project' ? 'warn' : 'neutral'));
    if (e.refused) r.el.querySelector('.sp-row-title')?.append(chip('Not allowed', 'warn'));
    r.descEl.title = line;
    if (last) {
      const res = hookResult(last);
      const text = h('div', { class: `sp-hook-last${res.bad ? ' bad' : ''}`, title: last.stderr ?? '', html: res.bad ? icon('circle-alert', 13) : '' }, h('span', {}, `Last run: ${res.text}`));
      r.descEl.after(text);
    }
    if (e.source === 'user' || e.source === 'project') {
      const scope = e.source;
      r.control.append(
        iconButton('trash', `Remove ${e.command}`, async () => {
          const folder = here();
          if (!(await ctx.confirm({ title: 'Remove this hook?', description: `It is taken out of ${tilde(e.sourceLabel)}.`, confirmLabel: 'Remove', danger: true }))) return;
          try {
            render(await ctx.call('hooks.remove', scope, e.name, folder));
          } catch (err) {
            r.problem(ctx.cleanError(err));
          }
        }),
      );
    }
    // (a mod's hooks go with the mod, whose switch is in Mods)
    if (e.source !== 'mod') {
      const input = switchControl(!e.off, (on) => {
        const rest = off().filter((n) => n !== e.name);
        void ctx.save(r, 'hooksOff', on ? rest : [...rest, e.name]).then(sync);
      });
      labelControls(input, r.titleId, r.descEl.id);
      r.control.append(input);
      rows.push({ entry: e, input, row: r });
    }
    return r.el;
  }

  function runRow(run: HookRunInfo): HTMLElement {
    const r = row({ id: `hook-run-${run.id}`, title: `${run.event}${run.target ? ` · ${run.target}` : ''}`, desc: hookRunLine(run), keywords: `hook run ${run.event} ${run.target} ${run.decision} recent runs log history exit code` });
    r.el.classList.add('sp-hook-run');
    r.descEl.title = hookRunLine(run);
    const bad = run.decision === 'error' || run.decision === 'timeout' || run.decision === 'skipped';
    const tone = run.decision === 'deny' || run.decision === 'block' ? 'warn' : bad ? 'danger' : run.decision ? 'ok' : 'neutral';
    r.el.querySelector('.sp-row-title')?.append(chip(run.decision || 'no decision', tone));
    return r.el;
  }

  const clear = iconButton('trash', 'Clear the runs', async (b) => {
    b.disabled = true;
    try {
      render(await ctx.call('hooks.clearRuns'));
    } catch (err) {
      tools.problem(ctx.cleanError(err));
    } finally {
      b.disabled = false;
    }
  });
  cardAction(runsCard, clear);

  function render(info: HooksInfo): void {
    rows = [];
    const out: HTMLElement[] = [];
    const only = ctx.managed()?.hooks;
    add.hidden = Boolean(only);
    if (only) out.push(note(only));
    else if (info.disabled) out.push(note(`disableAllHooks is set in your settings.json, so only mod hooks${ctx.managed() ? ' and those of your organisation' : ''} run.`, 'error'));
    const last = new Map(info.runs.map((r) => [`${r.source} ${r.name}`, r]));
    for (const { event } of HOOK_EVENTS) info.hooks.filter((e) => e.event === event).forEach((e, i) => out.push(hookRow(e, i, last.get(`${e.source} ${e.name}`))));
    if (info.problems.length) {
      const p = row({ id: 'hooks-problems', title: 'Skipped', desc: '', keywords: 'invalid error skipped problem' });
      p.problem(info.problems.map((x) => `${x.key}: ${x.message}`).join('; '));
      out.push(p.el);
    }
    redraw(listEl, () => listEl.replaceChildren(out.length ? card(null, ...out) : note('No hooks yet.')));
    // Recent runs: only when there are any
    const runs = [...info.runs].reverse().slice(0, 50);
    runsCard.body.replaceChildren(...runs.map(runRow));
    runsCard.hidden = !runs.length;
    sync();
    ctx.refreshSearch();
  }

  onPush('hooks:changed', (info) => {
    if (info && typeof info === 'object' && Array.isArray(info.hooks) && el.isConnected) render(info);
  });
  // A file changed on disk or was trusted, a plugin came or went: the hooks in effect may have too.
  const again = () => {
    if (el.isConnected) void load();
  };
  onPush('settings:changed', again);
  onPush('plugins:changed', again);

  async function load(): Promise<'ok' | 'absent'> {
    try {
      render(await ctx.call('hooks.info'));
      if (form && form.folder !== here() && !form.el.typed()) closeForm();
      const left = form ? null : unsaved.get();
      if (left && (left.scope === 'user' || left.folder === here())) showForm(left);
    } catch (err) {
      if (ctx.isUnknown(err)) return 'absent';
      listEl.replaceChildren(note(`The hooks could not be read: ${ctx.cleanError(err)}`, 'error'));
      runsCard.hidden = true;
    }
    return 'ok';
  }

  return { id: 'hooks', el, load, sync };
}
