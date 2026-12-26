// A document, a workbook or slides for the user to look at, as HTML that the window's own viewer shows (outputs/artifacts.ts).
// It is made from the same lines a model reads, so the two see the same file. All of the file's text is escaped here, its
// links are web and mail addresses only, and its pictures are in the page: nothing is fetched.

import { columnName } from './cells';
import { csvRows, csvText } from './csv';
import { readDocx } from './docx-read';
import { type Pictures, pictureType, plural } from './parts';
import { readPptx } from './pptx-read';
import { escapeXml } from './xml';
import { Workbook } from './xlsx-read';
import type { Zip } from './zip';

/** More of a sheet than this is for Excel */
const ROWS = 500;
const COLUMNS = 50;
/** Pictures larger than this together stay out: the page would take long to open */
const PICTURE_ROOM = 24 * 1024 * 1024;

/** Markup of the lines (docx-read.ts, pptx-read.ts) in words of HTML: links, changes, note numbers, pictures */
function inlineOf(zip: Zip, pictures: Pictures, editors: string[] = []): (text: string) => string {
  const change = (tag: string, did: string) => (all: string, text: string, by: string): string => (editors.length ? `<${tag} title="${did} by ${by || escapeXml(editors[0])}">${text}</${tag}>` : all);
  // (one that is alone is not named after each change: what stands in brackets there is the text's)
  const by = editors.length > 1 ? String.raw`\(([^()\n]*)\)` : '()';
  let room = PICTURE_ROOM;
  const picture = (all: string, n: string, alt = ''): string => {
    const part = pictures.list[Number(n) - 1]?.part;
    const data = part ? zip.read(part) : null;
    const mime = data && pictureType(data);
    if (!data || !mime || data.length > room) return `<span class="off">${all}</span>`;
    room -= data.length;
    return `<img src="data:${mime};base64,${Buffer.from(data).toString('base64')}" alt="${alt}">`;
  };
  return (text) =>
    escapeXml(text)
      .replace(/\[([^[\]\n]*)\]\(((?:https?:\/\/|mailto:)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>')
      .replace(new RegExp(String.raw`\{\+\+([^]*?)\+\+\}${by}`, 'g'), change('ins', 'Added'))
      .replace(new RegExp(String.raw`\{--([^]*?)--\}${by}`, 'g'), change('del', 'Taken out'))
      .replace(/~~(?=\S)([^\n]*?\S)~~/g, '<s>$1</s>')
      .replace(/\[\^(\d+)\]/g, '<sup>$1</sup>')
      .replace(/\[image (\d+)(?:: ([^\]\n]*))?\]/g, picture);
}

const row = (cells: string[], tag: string): string => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join('')}</tr>`;

/** Lines as docx-read.ts and pptx-read.ts write them: "# " a heading, "- " and "2. " a list, "| … |" a table, "> " a comment */
function linesToHtml(lines: string[], inline: (text: string) => string): string {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = lines[i + 1] ?? '';
    if (/^\|.*\|$/.test(line) && /^\|( --- \|)+$/.test(next)) {
      const rows: string[][] = [];
      for (; /^\|.*\|$/.test(lines[i] ?? ''); i++) rows.push(lines[i].slice(2, -2).split(/(?<!\\) \| /).map((c) => c.split('<br>').map((t) => inline(t.replace(/\\\|/g, '|'))).join('<br>')));
      i--;
      out.push(`<table><thead>${row(rows[0], 'th')}</thead><tbody>${rows.slice(2).map((r) => row(r, 'td')).join('')}</tbody></table>`);
      continue;
    }
    const heading = /^(#{1,6}) (.*)$/.exec(line);
    // The mark stands as Word shows it ("a.", "4.2"), so a list is lines with room before them
    const item = /^( *)(-|\(?[\p{L}\d]{1,6}(?:\.\d+)*[.)]) (.*)$/u.exec(line);
    const note = /^\[\^(\d+)\]: (.*)$/.exec(line);
    if (heading) out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
    else if (note) out.push(`<p class="note"><sup>${note[1]}</sup> ${inline(note[2])}</p>`);
    else if (line.startsWith('> ')) out.push(`<p class="note">${inline(line.slice(2).replace(/^\[(comment[^\]]*)\]/, '$1:'))}</p>`);
    else if (item && (item[1] || item[2] === '-' || /\d/.test(item[2]))) out.push(`<p class="item" style="margin-left:${Math.min(20, item[1].length + 1) * 12}px"><span class="mark">${item[2] === '-' ? '•' : escapeXml(item[2])}</span>${inline(item[3])}</p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  return out.join('\n');
}

const NUMBER = /^[-+(]?[^\p{L}\d]{0,3}\d[\d.,\s]*(?:[^\d\s]{0,3}|\s?\p{L}{1,4})\)?$/u;
/** A sheet: its letters and numbers at the edges, as Excel has them */
function grid(rows: { text: string; formula?: string; open?: boolean }[][], wide: number): string {
  const head = `<tr><th></th>${Array.from({ length: wide }, (_, i) => `<th>${columnName(i + 1)}</th>`).join('')}</tr>`;
  const cell = (c: { text: string; formula?: string; open?: boolean } | undefined): string => {
    if (!c) return '<td></td>';
    const kind = c.open ? ' class="open"' : NUMBER.test(c.text) ? ' class="num"' : '';
    return `<td${kind}${c.formula && !c.open ? ` title="${escapeXml(c.formula)}"` : ''}>${escapeXml(c.open ? (c.formula ?? '') : c.text).replace(/\n/g, '<br>')}</td>`;
  };
  return `<div class="grid"><table><thead>${head}</thead><tbody>${rows.map((r, i) => `<tr><th>${i + 1}</th>${Array.from({ length: wide }, (_, c) => cell(r?.[c])).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const cut = (what: string): string => `<p class="off">${what}</p>`;

export function previewXlsx(zip: Zip, main: string): string {
  const book = new Workbook(zip, main);
  const out: string[] = [];
  let open = false;
  for (const s of book.sheets) {
    if (s.other || s.hidden) continue;
    const rows: { text: string; formula?: string; open?: boolean }[][] = [];
    let wide = 0;
    let more = false;
    book.cells(s, (cell) => {
      if (cell.r > ROWS) {
        more = true;
        return false;
      }
      if (cell.c > COLUMNS) {
        more = true;
        return;
      }
      (rows[cell.r - 1] ??= [])[cell.c - 1] = { text: cell.text.slice(0, 2000), formula: cell.formula, open: cell.open };
      wide = Math.max(wide, cell.c);
      open ||= cell.open === true;
    });
    out.push(`<h2>${escapeXml(s.name)}</h2>`, rows.length ? grid(Array.from(rows, (r) => r ?? []), wide) : cut('Nothing in it'), more ? cut(`Only the first ${ROWS} rows and ${COLUMNS} columns are shown here.`) : '');
  }
  if (open) out.unshift(cut('Formulas in grey show their result once Excel has opened and saved the file.'));
  return out.join('\n');
}

export function previewCsv(bytes: Buffer, ext: string): string {
  const rows = csvRows(csvText(bytes), ext, ROWS + 1);
  const wide = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const shown = rows.slice(0, ROWS).map((r) => r.slice(0, COLUMNS).map((text) => ({ text: text.slice(0, 2000) })));
  return `${rows.length ? grid(shown, Math.min(wide, COLUMNS)) : cut('Nothing in it')}${rows.length > ROWS || wide > COLUMNS ? cut(`Only the first ${ROWS} rows and ${COLUMNS} columns are shown here.`) : ''}`;
}

export function previewPptx(zip: Zip, main: string): string {
  const { slides, pictures } = readPptx(zip, main);
  const inline = inlineOf(zip, pictures);
  return slides.map((s, i) => `<section class="slide"><p class="off">Slide ${i + 1} of ${slides.length}</p>${linesToHtml(s.split('\n').map((l) => l.replace(/^# /, '## ')), inline)}</section>`).join('\n') || cut('No slides');
}

export function previewDocx(zip: Zip, main: string): string {
  const { head, lines, pictures, editors } = readDocx(zip, main);
  const inline = inlineOf(zip, pictures, editors);
  const edges = head.filter((l) => /^(Header|Footer): /.test(l)).map((l) => `<p class="off">${inline(l)}</p>`);
  const changes = !editors.length ? 0 : lines.join('\n').match(/\{(\+\+|--)[^]*?\1\}/g)?.length ?? 0;
  return [...edges, changes ? cut(`${plural(changes, 'tracked change')}: what was added is underlined, what was taken out is struck through. Point at one to see whose it is.`) : '', linesToHtml(lines, inline) || cut('No text')].join('\n');
}
