// Settings → Usage: what the model calls of the last 7 or 30 days came to, over all sessions, by project and by model
// (main/records/usage.ts), and the same days as a file for a spreadsheet. To read, with nothing to set but the days.
// In a space the heading says whose they are: these calls are the space's alone.

import type { UsageGroup, UsageSum, UsageTotals } from '../../shared/records';
import { spaceTag } from '../bars/index.js';
import { h } from '../dom.js';
import { tilde } from '../home.js';
import type { Ctx, Section } from './ctx.js';
import { usageCost, usageTokens } from './model.js';
import { busy, button, card, type CardEl, note, row, sectionTitle, segmented } from './ui.js';

/** A list shows this many; the rest are one row together */
const MOST = 8;

const calls = (n: number): string => `${n.toLocaleString('en-US')} call${n === 1 ? '' : 's'}`;

function figures(id: string, title: string, sum: UsageSum, more = '', keywords = ''): HTMLElement {
  const r = row({ id, title, desc: [more, calls(sum.calls), usageTokens(sum)].filter(Boolean).join(' · '), keywords: `usage ${keywords}` }, h('span', { class: 'sp-figure' }, usageCost(sum)));
  r.el.classList.add('sp-figures');
  return r.el;
}

export function usageSection(ctx: Ctx): Section {
  const title = sectionTitle('Usage');
  const el = h('section', {}, title);
  void ctx.call('spaces.list').then(({ here }) => here && title.append(' ', spaceTag(here)), () => undefined);
  let days = 7;
  const choices = [
    { value: 7, label: '7 days' },
    { value: 30, label: '30 days' },
  ];
  const span = segmented(choices, days, (v) => {
    days = v;
    void read();
  });
  const total = row({ id: 'usage-total', title: 'Model calls', desc: '', keywords: 'usage cost costs money dollars spend spent tokens bill billing total week month days report' }, span);
  const projects = card('By project');
  const models = card('By model');
  const about = note('');
  el.append(card(null, total), projects, models, about);

  function list(into: CardEl, kind: string, groups: UsageGroup[], name: (g: UsageGroup) => string): void {
    const shown = groups.length > MOST + 1 ? groups.slice(0, MOST) : groups;
    const rest = groups.slice(shown.length);
    into.hidden = !groups.length;
    into.body.replaceChildren(...shown.map((g, i) => figures(`usage-${kind}-${i}`, name(g), g, g.code, kind)));
    if (!rest.length) return;
    const sum: UsageSum = { calls: 0, unpriced: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, usd: 0 };
    for (const g of rest) for (const k of Object.keys(sum) as (keyof UsageSum)[]) sum[k] += g[k];
    into.body.append(figures(`usage-${kind}-rest`, `${rest.length} more`, sum, '', kind));
  }

  function render(t: UsageTotals): void {
    const { all } = t;
    // (without the space it would print the numbers of your own folders)
    const command = `silo ${t.space ? `--space ${t.space} ` : ''}usage`;
    about.textContent = `Dollars are an estimate, from the prices known when each call was made. Deleted sessions are counted too. For a spreadsheet: ${command} --csv`;
    const [first, ...more] = t.unread ?? [];
    total.problem(first ? `${more.length ? `${more.length + 1} files` : first} cannot be read, so ${more.length ? 'their' : 'its'} calls are not in these numbers. To find ${more.length ? 'them' : 'it'}: ${command}` : null);
    total.setDesc(all.calls ? `${usageCost(all)} · ${calls(all.calls)} · ${usageTokens(all)}` : 'None yet.');
    save.disabled = !all.calls;
    list(projects, 'project', t.byProject, (g) => tilde(g.project ?? ''));
    list(models, 'model', t.byModel, (g) => g.model ?? '');
    ctx.refreshSearch();
  }

  // ---------- The days on screen as a file ----------

  const save = button('Export CSV', (b) => void busy(b, () => exportDays()));
  const sheet = row({ id: 'usage-export', title: 'Export', desc: 'These days for a spreadsheet, a line for each day, project, model and purpose.', keywords: 'usage csv excel numbers invoice bill download' }, save);
  total.el.after(sheet.el);

  async function exportDays(): Promise<void> {
    try {
      if (await ctx.call('usage.export', days)) sheet.saved();
      sheet.problem(null);
    } catch (err) {
      sheet.problem(`Couldn't export it: ${ctx.cleanError(err)}`);
    }
  }

  async function read(): Promise<'ok' | 'absent'> {
    const asked = days;
    try {
      const t = await ctx.call('usage.totals', asked);
      // (the other span was picked meanwhile)
      if (asked === days) render(t);
    } catch (err) {
      if (ctx.isUnknown(err)) return 'absent';
      total.problem(`Couldn't read the usage: ${ctx.cleanError(err)}`);
    }
    return 'ok';
  }
  return { id: 'usage', el, load: read };
}
