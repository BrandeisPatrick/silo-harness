// One line on a page of Settings for what Claude Code's settings files hold that belongs there and is not taken by itself,
// since it loosens something or runs it ("Found in .claude: 2 allow rules"), with Copy. The question shows each thing in
// full, and where it goes (main: config/claude-copy.ts). No line where there is nothing.

import type { ClaudeFound } from '../../shared/settings-info';
import { h } from '../dom.js';
import { onPush } from '../rpc.js';
import type { Ctx } from './ctx.js';
import { button, row } from './ui.js';

export function claudeFound(ctx: Ctx, page: ClaudeFound['page']): { el: HTMLElement; load(): Promise<void> } {
  const el = h('div', { class: 'sp-claude-found', hidden: true });

  async function copy(f: ClaudeFound, say: (message: string | null) => void): Promise<void> {
    const [first, ...more] = f.copies;
    const folder = ctx.config().workingDirectory;
    const stays = f.leaves.length ? [{ text: 'This stays there:', items: f.leaves }] : [];
    const yes = await ctx.confirm(
      first
        ? { title: 'Copy from .claude?', description: `${first.to}:`, items: first.items, more: [...more.map((c) => ({ text: `${c.to}:`, items: c.items })), ...stays], confirmLabel: 'Copy', icon: 'copy', read: page !== 'permissions' }
        : { title: 'Not copied from .claude', items: f.leaves, confirmLabel: 'Close', notice: true },
    );
    if (!yes || !first) return;
    try {
      const { found, applied } = await ctx.call('settings.copyClaude', page, f.stamp, folder);
      render(found);
      if (!applied) said('It is in the project’s settings.json now, and counts once you apply that file in Developer.');
    } catch (err) {
      say(ctx.cleanError(err));
    }
  }

  /** What came of it, where the line was: there is nothing more to copy */
  function said(text: string): void {
    const r = row({ id: `claude-found-${page}`, title: 'Copied from .claude', desc: text });
    el.replaceChildren(r.el);
    el.hidden = false;
  }

  function render(all: ClaudeFound[]): void {
    const f = all.find((x) => x.page === page);
    el.hidden = !f;
    el.replaceChildren();
    if (!f) return;
    const r = row(
      { id: `claude-found-${page}`, title: `Found in .claude: ${f.text}`, keywords: 'claude code .claude settings.json import copy take over bring found' },
      button(f.copies.length ? 'Copy…' : 'Why not', () => void copy(f, r.problem), { aria: `${f.copies.length ? 'Copy' : 'Why it is not used'}: ${f.text}` }),
    );
    el.append(r.el);
  }

  async function load(): Promise<void> {
    try {
      render(await ctx.call('settings.claudeFound'));
    } catch {
      el.hidden = true;
    }
    ctx.refreshSearch();
  }
  onPush('settings:changed', () => {
    if (el.isConnected) void load();
  });
  return { el, load };
}
