// Settings → Flows: the flows of the project, the user and the plugins (docs/flows.md), each with a switch and what is
// wrong with its file. A click opens the file (text-parts.ts). They run in the Flow tab beside the chat.

import type { FlowInfo, FlowProblem } from '../../shared/flows';
import { h } from '../dom.js';
import type { Ctx, Section } from './ctx.js';
import { offList, opener, partsPage, type Part } from './parts-page.js';
import { textParts } from './text-parts.js';
import { listDesc, note, row } from './ui.js';

const SETTINGS = 'https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/flows.md#the-file';

const STARTER = `---
name: setup-guide
description: Writes the setup guide and tries each step.
limits: $2, 20 min
---

## Write
Write how a new colleague sets up this project, from README.md and the build files.

## Check
- gets: Write
- may: run commands
- if not approved: back to Write, at most 2 times
Does every step work on a fresh clone? Each one that does not is a problem.
`;

/** "Line 4: …" for each mistake, the ones that keep it from starting first */
const mistakes = (problems: FlowProblem[]): string => [...problems].sort((a, b) => Number(a.warning ?? false) - Number(b.warning ?? false)).map((p) => `Line ${p.line}: ${p.text}`).join('\n');

export function flowsSection(ctx: Ctx): Section {
  const page = partsPage(ctx, {
    id: 'flows',
    title: 'Flows',
    about: 'Several agents, one after another, from a file you can read and change.',
    keywords: 'flow flows steps agents pipeline workflow sign check /flow folder path where',
    menu: () => [...text.items(), page.folder('flows')],
  });
  const off = offList(ctx, 'flowsOff', page.top);
  const text = textParts(ctx, page, {
    what: 'flow',
    starter: STARTER,
    hint: ['Each ## is a step with an agent of its own, unless a line under it such as "- person: you" says otherwise. ', h('a', { href: SETTINGS, target: '_blank', rel: 'noopener', class: 'link-btn' }, 'All settings of a step')],
    look: async (raw, folder, file) => {
      const { who, problems } = await ctx.call('flows.look', raw, folder, file);
      return { says: who, wrong: mistakes(problems.filter((p) => !p.warning)) };
    },
    read: (name, folder) => ctx.call('flows.text', name, folder),
    write: (raw, to, folder) => ctx.call('flows.save', raw, to, folder),
    // (who signs, what a step may do, a limit: a slip of the hand there is told, and nothing is asked)
    changed: async (was, now) => {
      const news = await ctx.call('flows.difference', was, now);
      return news.length ? `Saved. ${news.join('. ')}.` : '';
    },
    bring: () => ctx.call('flows.import'),
    reload,
    starts: (name) => `/flow ${name} `,
  });

  function flowPart(f: FlowInfo): Part {
    const r = row({ id: `flow-${f.source}-${f.name.replace(/[^\p{L}\p{N}-]+/gu, '_')}`, title: f.name, keywords: `flow ${f.description} ${f.steps.map((s) => s.name).join(' ')}` });
    listDesc(r, [f.instead && `${f.instead[0].toUpperCase()}${f.instead.slice(1)}.`, f.description].filter(Boolean).join(' '));
    r.el.querySelector<HTMLElement>('.sp-row-name')!.title = f.file;
    if (f.problems.length) r.problem(mistakes(f.problems));
    off.add(f.name, r, f.name.split(':').pop());
    return { key: f.name, whose: f.source, row: r, opener: opener(r, () => text.toggle({ name: f.name, file: f.file, whose: f.source, plugin: f.plugin })) };
  }

  async function reload(): Promise<void> {
    const flows = await ctx.call('flows.all', ctx.currentSessionId());
    off.clear();
    page.draw(flows.map(flowPart), 'No flows yet. New starts from a short one that works, or ask the agent: /create-flow.', off.sync);
  }
  page.follow(reload, 'flows:changed');

  return {
    id: 'flows',
    el: page.el,
    async load() {
      try {
        await reload();
        await text.restore();
      } catch (err) {
        if (ctx.isUnknown(err)) return 'absent';
        page.list.replaceChildren(note(`Couldn't list the flows: ${ctx.cleanError(err)}`, 'error'));
      }
      return 'ok';
    },
    sync: off.sync,
    closed: () => page.say(''),
  };
}
