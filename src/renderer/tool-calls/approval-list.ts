// A card about several things at once (approval_request.list): a row for each, which opens to its whole text. What holds
// for all of them is said once, above.

import type { ApprovalItem } from '../../shared/types';
import { h } from '../dom.js';

export function approvalList(items: ApprovalItem[]): HTMLElement[] {
  const same = items[0].about.filter((line) => items.every((it) => it.about.includes(line)));
  const rows = items.map((it) => {
    const own = it.about.filter((line) => !same.includes(line));
    const first = it.text.replace(/\s+/g, ' ').trim();
    return h(
      'li',
      {},
      h(
        'details',
        {},
        h('summary', {}, h('span', { class: 'approval-item' }, it.title), h('span', { class: 'approval-item-about', title: [...own, first].join('\n') }, [...own, first].join(' · '))),
        h('pre', { class: 'args prose' }, [...own, ...(own.length ? [''] : []), it.text].join('\n')),
      ),
    );
  });
  return [...(same.length ? [h('p', { class: 'prompt-text' }, same.join('. '))] : []), h('ol', { class: 'approval-list' }, ...rows)];
}
