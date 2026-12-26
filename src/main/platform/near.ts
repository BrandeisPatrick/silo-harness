// What somebody may have meant who misspelled a name: the nearest of the names there are.

/** How many letters differ, two that changed places counted once */
function distance(a: string, b: string): number {
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last;
    last = row;
  }
  return last[b.length];
}

/** ' Did you mean "Write"?' when one of the names is close to what was written, else '' */
export function didYouMean(word: string, names: readonly string[]): string {
  const at = word.trim().toLowerCase();
  let best = '';
  let least = Math.max(1, Math.floor(at.length / 3)) + 1;
  for (const n of names) {
    const d = distance(at, n.toLowerCase());
    if (d < least) [best, least] = [n, d];
  }
  return best ? ` Did you mean "${best}"?` : '';
}
