// Settings → Instructions: the files the agent is told first, in the order it reads them, each with an editor under its
// row; the ones that can be written while there is none; and the extra system prompt. Main reads and saves the files
// (workspace/instruction-files.ts) and takes no other path.

import type { InstructionFileInfo, InstructionsInfo } from '../../shared/instructions';
import { formatBytes, h } from '../dom.js';
import { onPush } from '../rpc.js';
import type { Ctx, Section } from './ctx.js';
import { type Kept, formPanel, kept } from './form.js';
import { pluginRowId } from './model.js';
import { button, card, chip, note, redraw, row, sectionTitle, type Row } from './ui.js';

const KEYWORDS = 'instructions memory prompt rules CLAUDE.md AGENTS.md SILOHARNESS.md file';

/** What an open editor holds; it stays when the list is read again and when Settings closes */
interface Editor {
  el: HTMLElement;
  field: HTMLTextAreaElement;
}

export function instructionsSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Instructions'));
  const intro = note('Read at the start of every session, from the top. The last has the last word.');
  const listEl = h('div', {});
  const extra = ctx.textField({
    id: 'systemPromptExtra',
    inputId: 'systemPromptExtra',
    title: 'Extra system prompt',
    desc: 'Added to every request.',
    keywords: 'instructions rules prompt memory system',
    field: 'systemPromptExtra',
    multiline: true,
    placeholder: 'House rules, coding style, project context…',
    parse: (t) => ({ ok: true, value: String(t ?? '') }),
  });
  el.append(intro, listEl, card(null, extra));
  const editors = new Map<string, Editor>();
  /** What was typed in the editor of a file, and the text it was opened with */
  const unsaved = (path: string): Kept<{ text: string; opened: string }> => kept(`instructions:${path}`);

  /** `left`: what was typed in it before a reload or a quit */
  async function edit(f: InstructionFileInfo, r: Row, left?: { text: string; opened: string }): Promise<void> {
    try {
      const opened = left ? left.opened : await ctx.call('instructions.read', f.path);
      const field = h('textarea', { class: 'sp-input mono sp-file-text', spellcheck: 'false', 'aria-label': f.label, placeholder: f.scope === 'user' ? 'What you want in every project…' : 'What everyone who works in this project should know…' });
      field.value = left?.text ?? opened;
      const box = formPanel(
        {
          label: `Edit ${f.label}`,
          plain: true,
          save: 'Save',
          confirm: ctx.confirm,
          draft: { keep: () => unsaved(f.path).set({ text: field.value, opened }), drop: unsaved(f.path).drop, typed: Boolean(left) },
          onCancel: () => close(f.path),
          async onSave() {
            const info = await ctx.call('instructions.write', f.path, field.value, opened);
            editors.delete(f.path);
            unsaved(f.path).drop();
            render(info);
            rowOf(f.path)?.querySelector<HTMLElement>('button')?.focus();
          },
        },
        field,
      );
      editors.set(f.path, { el: box, field });
      // (the list may have been drawn anew while the file was read)
      const at = left ? r.el : (rowOf(f.path) ?? r.el);
      at.after(box);
      at.classList.add('editing');
      if (!left) field.focus();
    } catch (err) {
      r.problem(ctx.cleanError(err));
    }
  }

  function close(path: string): void {
    editors.get(path)?.el.remove();
    editors.delete(path);
    const at = rowOf(path);
    at?.classList.remove('editing');
    at?.querySelector<HTMLElement>('button')?.focus();
  }

  const rowOf = (path: string) => [...listEl.querySelectorAll<HTMLElement>('.sp-row')].find((x) => x.title === path);

  function fileRows(f: InstructionFileInfo, i: number): HTMLElement[] {
    const there = f.size > 0;
    const whose = f.plugin ? 'A plugin, in every project' : f.shared ? 'You, in every space: change it outside this one' : f.scope === 'user' ? 'You, in every project' : f.folder ? 'Another folder of this session' : 'This project';
    // (what a plugin says is changed on its card, or by your own file, which comes after it)
    const act = f.plugin
      ? button('Show', () => ctx.show('plugins', { row: pluginRowId(f.plugin!) }), { aria: `Show the plugin ${f.plugin}` })
      : button(there ? 'Edit' : 'Write', () => void (editors.has(f.path) ? editors.get(f.path)!.field.focus() : edit(f, r)), { icon: there ? 'pencil' : 'plus', aria: `${there ? 'Edit' : 'Write'} ${f.label}` });
    const r: Row = row({ id: there ? `instructions-${i}` : `instructions-new-${f.scope}`, title: f.label, desc: there ? `${whose} · ${formatBytes(f.size)}` : `${whose}. Not written yet.`, keywords: `${KEYWORDS}${f.plugin ? ' plugin' : ''}` }, f.shared ? null : act);
    r.el.title = f.path;
    r.el.classList.add('sp-file');
    if (f.cut) {
      const c = chip(f.cut === 'shortened' ? 'Shortened to fit' : 'Left out to fit', 'warn');
      c.title = 'All the files together are more than is sent. Those further up give way first.';
      r.el.querySelector('.sp-row-title')!.append(c);
    }
    const left = editors.has(f.path) || f.plugin || f.shared ? null : unsaved(f.path).get();
    if (left) void edit(f, r, left);
    const open = editors.get(f.path);
    r.el.classList.toggle('editing', Boolean(open));
    return open ? [r.el, open.el] : [r.el];
  }

  function render(info: InstructionsInfo): void {
    const all = info.files.reduce((n, f) => n + f.size, 0);
    intro.textContent = `Read at the start of every session, from the top. The last has the last word.${all > info.budget ? ` Together they are ${formatBytes(all)}, and ${formatBytes(info.budget)} are sent: shorten one.` : ''}`;
    // In the order they are read: a plugin's, yours, then the project's, also the ones that are not there yet
    const of = (plugins: boolean) => info.files.filter((f) => (f.scope === 'plugin') === plugins);
    const missing = (scope: string) => info.open.filter((f) => f.scope === scope);
    redraw(listEl, () => listEl.replaceChildren(card(null, ...[...of(true), ...missing('user'), ...of(false), ...missing('project')].flatMap(fileRows))));
    ctx.refreshSearch();
  }

  async function load(): Promise<'ok' | 'absent'> {
    try {
      render(await ctx.call('instructions.list'));
    } catch (err) {
      if (ctx.isUnknown(err)) return 'absent';
      listEl.replaceChildren(note(`The files could not be read: ${ctx.cleanError(err)}`, 'error'));
    }
    return 'ok';
  }
  onPush('parts:changed', () => {
    if (listEl.offsetParent) void load();
  });

  return { id: 'instructions', el, load };
}
