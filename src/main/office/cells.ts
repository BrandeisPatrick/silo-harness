// Cells of a sheet: their addresses, how a number is shown by its format (dates always as 2026-03-04, whatever the
// format's own order of day and month), and formulas moved from one cell to another.

export interface Range {
  /** 1-based, the last ones included; Infinity: to the end */
  c1: number;
  r1: number;
  c2: number;
  r2: number;
}

export const MAX_COLUMN = 16_384;
export const MAX_ROW = 1_048_576;

export function columnName(n: number): string {
  let s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
export function columnNumber(s: string): number {
  let n = 0;
  for (const c of s.toUpperCase()) n = n * 26 + c.charCodeAt(0) - 64;
  return n;
}
export const address = (c: number, r: number): string => `${columnName(c)}${r}`;

/** "B5" → its column and row; null for anything else */
export function cellAt(s: string): { c: number; r: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/.exec(s.trim());
  const c = m ? columnNumber(m[1]) : 0;
  return m && c <= MAX_COLUMN && Number(m[2]) <= MAX_ROW ? { c, r: Number(m[2]) } : null;
}

/** "A1:F20", "B5", "A:C", "3:9", "A20:" and "A20:F" (to the end); null for anything else */
export function rangeOf(s: string): Range | null {
  const [a, b, more] = s.trim().split(':');
  if (more !== undefined) return null;
  const from = cellAt(a);
  if (from) {
    if (b === undefined) return { c1: from.c, r1: from.r, c2: from.c, r2: from.r };
    if (!b.trim()) return { c1: from.c, r1: from.r, c2: Infinity, r2: Infinity };
    const down = /^\$?([A-Za-z]{1,3})$/.exec(b.trim());
    if (down) return { c1: Math.min(from.c, columnNumber(down[1])), r1: from.r, c2: Math.max(from.c, columnNumber(down[1])), r2: Infinity };
    const to = cellAt(b);
    return to && { c1: Math.min(from.c, to.c), r1: Math.min(from.r, to.r), c2: Math.max(from.c, to.c), r2: Math.max(from.r, to.r) };
  }
  if (b === undefined) return null;
  const cols = [a, b].map((x) => /^\$?([A-Za-z]{1,3})$/.exec(x.trim())?.[1]);
  if (cols[0] && cols[1]) return { c1: Math.min(...cols.map((c) => columnNumber(c!))), r1: 1, c2: Math.max(...cols.map((c) => columnNumber(c!))), r2: Infinity };
  const rows = [a, b].map((x) => Number(/^\$?([1-9]\d{0,6})$/.exec(x.trim())?.[1]));
  return rows[0] && rows[1] ? { c1: 1, r1: Math.min(...rows), c2: Infinity, r2: Math.max(...rows) } : null;
}
export const rangeText = (r: Range): string => (r.c1 === r.c2 && r.r1 === r.r2 ? address(r.c1, r.r1) : `${address(r.c1, r.r1)}:${address(r.c2, r.r2)}`);

/** A formula's parts: a text in quotes, a sheet's name in quotes, a cell or whole columns or rows, a word, anything else */
const FORMULA = /"(?:[^"]|"")*"|'(?:[^']|'')*'!?|(\$?[A-Za-z]{1,3})(\$?\d{1,7})(?![\w.(!])|(\$?[A-Za-z]{1,3}):(\$?[A-Za-z]{1,3})(?![\w.(!])|(\$?\d+):(\$?\d+)|[\p{L}_\\][\p{L}\p{N}_.\\]*|[^]/gu;

/** A formula as it reads `dc` columns and `dr` rows further on: what has no $ moves along */
export function moveFormula(f: string, dc: number, dr: number): string {
  const col = (s: string) => (s.startsWith('$') ? s : columnName(columnNumber(s) + dc));
  const row = (s: string) => (s.startsWith('$') ? s : String(Number(s) + dr));
  return f.replace(FORMULA, (t: string, c?: string, r?: string, c1?: string, c2?: string, r1?: string, r2?: string) => {
    if (c && r) return cellAt(t) ? col(c) + row(r) : t;
    if (c1 && c2) return `${col(c1)}:${col(c2)}`;
    return r1 && r2 ? `${row(r1)}:${row(r2)}` : t;
  });
}

// ---------- Dates ----------

const DAY = 86_400_000;
/** The day a serial number means. Day 60 is a 29 February 1900 that never was: Excel took it over from Lotus */
function dayIso(serial: number, from1904: boolean): string {
  const day = Math.floor(serial);
  const at = from1904 ? Date.UTC(1904, 0, 1) + day * DAY : Date.UTC(1899, 11, day < 60 ? 31 : 30) + day * DAY;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? String(serial) : d.toISOString().slice(0, 10);
}

/** "2026-03-04" or "2026-03-04 14:30(:15)" → its serial number; null when it is no such date */
export function serialOf(s: string): { serial: number; time: boolean } | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(s.trim());
  if (!m) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(at).toISOString().slice(0, 10) !== `${m[1]}-${m[2]}-${m[3]}` || Number(m[4] ?? 0) > 23 || Number(m[5] ?? 0) > 59 || Number(m[6] ?? 0) > 59 || Number(m[1]) < 1901) return null;
  const day = (at - Date.UTC(1899, 11, 30)) / DAY;
  return { serial: day + (Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) / 86_400, time: m[4] !== undefined };
}

// ---------- Formats ----------

/** The formats that have a number instead of a text in the file */
export const BUILT_IN: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 5: '$#,##0;($#,##0)', 6: '$#,##0;($#,##0)', 7: '$#,##0.00;($#,##0.00)', 8: '$#,##0.00;($#,##0.00)', 9: '0%', 10: '0.00%', 11: '0.00E+00',
  14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm', 19: 'h:mm:ss', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm', 27: 'yyyy-mm-dd', 30: 'yyyy-mm-dd', 36: 'yyyy-mm-dd',
  37: '#,##0;(#,##0)', 38: '#,##0;(#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;(#,##0.00)', 41: '#,##0;(#,##0);"-"', 42: '$#,##0;($#,##0);"-"', 43: '#,##0.00;(#,##0.00);"-"', 44: '$#,##0.00;($#,##0.00);"-"',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss', 48: '0.0E+0', 49: '@', 50: 'yyyy-mm-dd', 57: 'yyyy-mm-dd',
};

/** A format without what is not a sign of its own: texts, colours, the width of a letter */
export const bare = (code: string): string => code.replace(/"[^"]*"|\\.|_.|\*.|\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '');

export type Shown = { text: string; /** It shows less than the number has */ rounded: boolean };
const general = (n: number): string => String(Number(n.toPrecision(15)));

export function showNumber(n: number, code: string | undefined, from1904 = false): Shown {
  if (!code || /^general$/i.test(code) || code === '@') return { text: general(n), rounded: false };
  const parts = code.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const plain = bare(parts[0]);
  if (/[ymdhs]/i.test(plain) && !/[0#?]/.test(plain.replace(/s\.0+/gi, ''))) return { text: showTime(n, plain, from1904), rounded: false };
  // Its own part for a number below zero, and for zero; there the sign is the format's to show
  const conditions = /\[[<>=]/.test(code);
  const at = conditions ? 0 : n < 0 && parts[1] !== undefined ? 1 : n === 0 && parts[2] !== undefined ? 2 : 0;
  const out = showPart(at === 1 ? -n : n, parts[at]);
  if (out === null) return { text: general(n), rounded: false };
  const shows = Number(out.digits);
  return { text: out.text, rounded: out.digits !== '' && Math.abs(shows - Math.abs(n * out.scale)) > Math.abs(n * out.scale) * 1e-12 };
}

function showTime(n: number, plain: string, from1904: boolean): string {
  const total = Math.round(n * 86_400);
  const two = (x: number) => String(x).padStart(2, '0');
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  if (/\[[hms]+\]/i.test(plain)) return n < 0 ? general(n) : `${h}:${two(m)}${/s/i.test(plain) ? `:${two(s)}` : ''}`;
  const time = /[hs]/i.test(plain);
  const day = /[yd]/i.test(plain) || !time;
  if (n < 0) return general(n);
  // (rounded to the second first, so that 23:59:59.9999 is the next day)
  const rest = total % 86_400;
  const clock = `${two(Math.floor(rest / 3600))}:${two(m)}${/s/i.test(plain) || s ? `:${two(s)}` : ''}`;
  return [day ? dayIso(total / 86_400, from1904) : '', time ? clock : ''].filter(Boolean).join(' ');
}

function showPart(n: number, code: string): { text: string; digits: string; scale: number } | null {
  let before = '';
  let after = '';
  let mask = '';
  let percent = 0;
  for (const m of code.matchAll(/"([^"]*)"|\\(.)|_.|\*.|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]|E[+-]0+|[0#?.,/]|./gi)) {
    const t = m[0];
    if (/^[0#?.,/]$|^E[+-]/i.test(t)) mask += t;
    else {
      if (t === '%') percent++;
      const words = m[1] ?? m[2] ?? m[3] ?? (/^[_*[]/.test(t) ? '' : t);
      if (mask) after += words;
      else before += words;
    }
  }
  // A fraction is shown as the number it is
  if (mask.includes('/')) return null;
  if (!mask) return { text: (before + after).trim(), digits: '', scale: 1 };
  if (/E/i.test(mask)) {
    const decimals = (/\.([0#?]*)/.exec(mask)?.[1] ?? '').length;
    const s = n.toExponential(decimals).replace(/e([+-])(\d)$/, 'e$10$2').toUpperCase();
    return { text: before + s + after, digits: String(Math.abs(Number(s))), scale: 1 };
  }
  // A comma after the last digit is a thousand less, one between two is what parts them
  const thousands = (mask.match(/,+(?=\.|$)/g) ?? []).join('').length;
  const scale = 100 ** percent / 1000 ** thousands;
  const [whole, part = ''] = mask.replace(/,+(?=\.|$)/g, '').split('.');
  const least = (part.match(/0/g) ?? []).length;
  let digits = Math.abs(n * scale).toFixed(Math.min(20, part.length));
  if (/e/.test(digits)) return null;
  // toFixed rounds 1.005 down, which is a little less than it seems; a program shows 1.01
  const near = Math.abs(Number(`${Math.round(Number(`${Number((Math.abs(n) * scale).toPrecision(15))}e${part.length}`))}e-${part.length}`));
  if (Number.isFinite(near)) digits = near.toFixed(Math.min(20, part.length));
  let [i, d = ''] = digits.split('.');
  while (d.length > least && d.endsWith('0')) d = d.slice(0, -1);
  if (/^[#?,]*$/.test(whole) && i === '0') i = '';
  i = i.padStart((whole.match(/0/g) ?? []).length, '0');
  if (/,/.test(whole)) i = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const number = d ? `${i}.${d}` : i;
  return { text: `${n < 0 && Number(digits) ? '-' : ''}${before}${number}${after}`.trim(), digits: digits, scale };
}
