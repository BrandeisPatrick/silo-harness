// Settings → Usage: what the model calls of the last 7 or 30 days came to, over all sessions, by project and by model
// (main/records/usage.ts). To read, with nothing to set but the days.

import type { UsageGroup, UsageSum, UsageTotals } from '../../shared/records';
import { h } from '../dom.js';
import { tilde } from '../home.js';
import type { Ctx, Section } from './ctx.js';
import { usageCost, usageTokens } from './model.js';
import { card, type CardEl, note, row, sectionTitle, segmented } from './ui.js';

/** A list shows this many; the rest are one row together */
const MOST = 8;

const calls = (n: number): string => `${n.toLocaleString('en-US')} call${n === 1 ? '' : 's'}`;

function figures(id: string, title: string, sum: UsageSum, more = '', keywords = ''): HTMLElement {
  const r = row({ id, title, desc: [more, calls(sum.calls), usageTokens(sum)].filter(Boolean).join(' · '), keywords: `usage ${keywords}` }, h('span', { class: 'sp-figure' }, usageCost(sum)));
  r.el.classList.add('sp-figures');
  return r.el;
}

export function usageSection(ctx: Ctx): Section {
  const el = h('section', {}, sectionTitle('Usage'));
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
    list(projects, 'project', t.byProject, (g) => tilde(g.project ?? ''));
    list(models, 'model', t.byModel, (g) => g.model ?? '');
    ctx.refreshSearch();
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
