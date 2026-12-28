// Settings → Skills: the skills and commands of the project, the user, the plugins and the app (docs/skills.md), each with
// a switch. A click opens its file (text-parts.ts), with the tools it asks for above it.

import type { SkillInfo } from '../../shared/types';
import { h } from '../dom.js';
import { whoseOf } from '../widgets/index.js';
import type { Ctx, Section } from './ctx.js';
import { offList, opener, partsPage, type Part } from './parts-page.js';
import { textParts } from './text-parts.js';
import { button, listDesc, note, row } from './ui.js';

const STARTER = `---
name: release-notes
description: Writes release notes from the commits since the last tag. Use it when asked for release notes or a changelog.
---

1. Read the commits since the last tag.
2. Group them: new, fixed, changed. Leave out what no user sees.
3. Write one plain line for each.
`;

export function skillsSection(ctx: Ctx): Section {
  let skills: SkillInfo[] = [];
  const page = partsPage(ctx, {
    id: 'skills',
    title: 'Skills',
    about: 'Know-how the agent takes up when a task calls for it, and your own / commands.',
    keywords: 'skill skills commands slash folder path where .claude/skills .agents/skills',
    menu: () => [...text.items(), page.folder('skills')],
  });
  const off = offList(ctx, 'skillsOff', page.top);
  const text = textParts(ctx, page, {
    what: 'skill',
    starter: STARTER,
    hint: 'The agent reads only the description until it takes the skill. The name is also its folder’s, and /name runs it.',
    read: (name, folder) => ctx.call('skills.open', name, folder),
    write: (raw, to, folder) => ctx.call('skills.save', raw, to, folder),
    bring: () => ctx.call('skills.import'),
    reload,
    facts,
    starts: (name) => (skills.find((s) => s.name === name)?.userInvocable === false ? '' : `/${name} `),
  });

  /** The tools the skill asks for, with the way back once the user agreed to them on a card, and the files it is for */
  function facts(name: string): HTMLElement[] {
    const el = h('div', { class: 'sp-skill-facts' });
    const line = (label: string, values: string[]) => h('div', { class: 'sp-skill-fact' }, h('span', { class: 'sp-skill-label' }, label), h('span', { class: 'sp-skill-values' }, ...values.map((v) => h('code', {}, v))));
    const fill = () => {
      const s = skills.find((x) => x.name === name);
      const again = button('Ask me again', async () => {
        try {
          draw(await ctx.call('skills.forgetTools', s!.path));
          fill();
          page.form()?.el.first.focus({ preventScroll: true });
        } catch (err) {
          page.form()?.el.problem(`Couldn't take that back: ${ctx.cleanError(err)}`);
        }
      }, { aria: `Ask me again before ${name} uses these tools` });
      el.replaceChildren(
        ...(s?.allowedTools?.length ? [line('Asks for', s.allowedTools), s.toolsAgreed ? h('div', { class: 'sp-skill-agreed' }, 'You allow these while the skill is in use.', again) : h('div', { class: 'sp-skill-agreed' }, 'You are asked the first time it uses one.')] : []),
        ...(s?.paths?.length ? [line('Only for', s.paths)] : []),
      );
      el.hidden = !el.childElementCount;
    };
    fill();
    return [el];
  }

  function skillPart(s: SkillInfo): Part {
    const whose = whoseOf(s.source);
    const r = row({ id: `skill-${s.source}-${s.name.replace(/[^a-z0-9-]+/gi, '_')}`, title: s.name, keywords: `skill command ${s.description}` });
    listDesc(r, s.description);
    r.el.querySelector<HTMLElement>('.sp-row-name')!.title = s.path;
    if (s.problems?.length) r.problem(s.problems.join('\n'));
    off.add(s.name, r);
    return { key: s.name, whose, row: r, opener: opener(r, () => text.toggle({ name: s.name, file: s.path, whose, shared: s.shared })) };
  }

  function draw(list: SkillInfo[]): void {
    skills = list;
    off.clear();
    page.draw(skills.map(skillPart), 'No skills yet.', off.sync);
  }

  async function reload(): Promise<void> {
    try {
      draw(await window.oc.skills.list());
    } catch (err) {
      page.list.replaceChildren(note(`Couldn't list the skills: ${ctx.cleanError(err)}`, 'error'));
    }
  }
  page.follow(reload);

  return {
    id: 'skills',
    el: page.el,
    async load() {
      await reload();
      await text.restore();
      return 'ok';
    },
    sync: off.sync,
    closed: () => page.say(''),
  };
}
