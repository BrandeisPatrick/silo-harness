// A search hit, shown where it is: the conversation scrolls to the text the result's line quotes and marks the words
// for a moment. What is folded over it opens. A hit in messages that a compaction folded away is not on screen, and the
// session shows its end as always.

/** What a search result quotes: the query and the line, with where its match is in it */
export interface FoundText {
  query: string;
  text: string;
  start: number;
  end: number;
}

const MARK = 'found-text';
/** Long enough to see where one landed, then the page reads as usual */
const MARK_MS = 4000;
/** How much of the line around its match says which message it is */
const AROUND = 40;

const wordsOf = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean);
/** Letters and digits alone: the line quotes the Markdown source, the page shows it drawn */
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Which of `texts` the result's line quotes: the last that has the words around the match (the search takes the newest), else the first with every word. -1: none. */
export function quotedIn(texts: string[], found: FoundText): number {
  const words = wordsOf(found.query);
  if (!words.length) return -1;
  const quote = letters(found.text.slice(Math.max(0, found.start - AROUND), found.end + AROUND));
  let first = -1;
  let last = -1;
  texts.forEach((t, i) => {
    const lower = t.toLowerCase();
    if (!words.every((w) => lower.includes(w))) return;
    if (first < 0) first = i;
    if (quote && letters(t).includes(quote)) last = i;
  });
  return last >= 0 ? last : first;
}

/** Where to mark in a text: the query as typed when it stands there, else the first place of each of its words. */
export function markedIn(text: string, query: string): [number, number][] {
  const lower = text.toLowerCase();
  const whole = query.trim().toLowerCase();
  const at = whole ? lower.indexOf(whole) : -1;
  if (at >= 0) return [[at, at + whole.length]];
  return wordsOf(query)
    .map((w): [number, number] => [lower.indexOf(w), lower.indexOf(w) + w.length])
    .filter(([from]) => from >= 0)
    .sort((a, b) => a[0] - b[0]);
}

/** Offsets in an element's text as ranges in its text nodes */
function rangesIn(el: HTMLElement, marks: [number, number][]): Range[] {
  const nodes: { node: Text; from: number }[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let length = 0;
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push({ node: n, from: length });
    length += n.data.length;
  }
  return marks.flatMap(([from, to]) => {
    const start = nodes.filter((n) => n.from <= from).at(-1);
    const end = nodes.filter((n) => n.from < to).at(-1);
    if (!start || !end) return [];
    const range = document.createRange();
    range.setStart(start.node, Math.min(from - start.from, start.node.data.length));
    range.setEnd(end.node, Math.min(to - end.from, end.node.data.length));
    return [range];
  });
}

let clearing: number | undefined;

/** Scrolls the conversation to the text a search result quotes, opens what is folded over it and marks it. False when it is not there. */
export function showFoundText(messages: HTMLElement, found: FoundText): boolean {
  const blocks = [...messages.children].flatMap((el) => (el.classList.contains('tool-group') ? [...el.querySelectorAll<HTMLElement>(':scope > .group-body > *')] : [el as HTMLElement])).filter((el) => !el.hidden && !el.classList.contains('turn-head'));
  const el = blocks[quotedIn(blocks.map((b) => b.textContent ?? ''), found)];
  if (!el) return false;
  // The turn's fold, then the run's line and the row
  const top = [...messages.children].find((c) => c.contains(el));
  if (top?.classList.contains('turn-hidden')) {
    let head = top.previousElementSibling;
    while (head && !head.classList.contains('turn-head')) head = head.previousElementSibling;
    head?.querySelector<HTMLElement>('.turn-head-btn')?.click();
  }
  const ranges = rangesIn(el, markedIn(el.textContent ?? '', found.query));
  for (const r of ranges) for (let up = r.startContainer.parentElement; up && up !== messages; up = up.parentElement) if (up instanceof HTMLDetailsElement) up.open = true;
  const place = (ranges[0] ?? el).getBoundingClientRect();
  const view = messages.getBoundingClientRect();
  messages.scrollTop += place.top - view.top - view.height / 3;
  CSS.highlights.set(MARK, new Highlight(...ranges));
  window.clearTimeout(clearing);
  clearing = window.setTimeout(() => CSS.highlights.delete(MARK), MARK_MS);
  return true;
}
