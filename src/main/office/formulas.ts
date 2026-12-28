// A formula taken apart: what is wrong with one that is about to be written (Excel calls a file broken for a single one it
// cannot read), how it stands in the file, and which cells one reads. It is not worked out.

import { columnNumber, MAX_COLUMN, MAX_ROW, type Range } from './cells';
import { ASKS_OUT, FUNCTIONS, LISTS, nameInFile, UNTOLD } from './functions';

/** What a formula can name in its workbook */
export interface Around {
  sheets: string[];
  /** The defined names, in small letters */
  names: Set<string>;
  tables: { name: string; sheet: string; at: Range; columns: string[] }[];
  /** How many other workbooks it has links to */
  links: number;
  /** It has functions of its own */
  macros: boolean;
}

/** Cells a formula reads: of this sheet, unless it names one or a row of them */
export interface Area extends Range {
  sheet?: string;
  last?: string;
  /** Which of the four has a $, and stays when the formula is copied on */
  fixed: { c1: boolean; r1: boolean; c2: boolean; r2: boolean };
}

export interface Formula {
  /** As the file has it */
  text: string;
  areas: Area[];
  names: string[];
  tables: string[];
  /** What it asks of each of these tables, as it says it: "Amount", "@Amount", "[#Headers],[Amount]" */
  asked: string[];
  /** Functions that Excel does not have, and nobody told us of */
  unknown: string[];
  /** Reads what cannot be told from its text */
  untold: boolean;
  /** Its result may fill other cells too */
  list: boolean;
}

export class FormulaError extends Error {}

const WORD = /[\p{L}_\\][\p{L}\p{N}_.\\?]*/uy;
const CELL = /(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d{0,6})(?![\p{L}\p{N}_.(\\])/uy;
const COLUMNS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![\p{L}\p{N}_.(\\])/uy;
const ROWS = /(\$?)([1-9]\d{0,6}):(\$?)([1-9]\d{0,6})(?![\p{L}\p{N}_.(\\])/uy;
const SHEET = /(?:'((?:[^']|'')+)'|((?:\[\d+\])?[\p{L}\p{N}_.]+(?::[\p{L}\p{N}_.]+)?|\[\d+\]))!/uy;
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?/iy;
const TEXT = /"(?:[^"]|"")*"/y;
const ERROR = /#(?:REF!|N\/A|NAME\?|VALUE!|DIV\/0!|NUM!|NULL!|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|GETTING_DATA)/iy;
const OPERATOR = /<=|>=|<>|[-+*/^&=<>]/y;
const SPACE = /\s*/y;
const SHEETS = /'(?:[^']|'')+'!/gu;
const CELL_LIKE = /^[A-Za-z]{1,3}\d+$/;
const TWO_SHEETS = /^:(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!/u;

type Kind = 'cell' | 'cells' | 'any' | 'value';
/** What a table is asked for: [#All], [@Price], [[#Headers],[Price]] */
const PIECE = /^\s*(?:\[((?:[^[\]']|'.)*)\]|(@)|([,:]))\s*/;

export class Reader {
  private at = 0;
  private readonly areas: Area[] = [];
  private readonly names: string[] = [];
  private readonly tables: string[] = [];
  private readonly asked: string[] = [];
  private readonly unknown: string[] = [];
  private untold = false;
  private list = false;
  private readonly out: string[] = [];
  /** Up to where `out` has the text */
  private done = 0;

  /**
   * `around`: what there is to name. Given, a name that leads nowhere is an error (a sheet, a table); a formula that is
   * in a file already is only read. `home`: the cell it is for, of which [@Price] is the row
   */
  constructor(private readonly s: string, private readonly around?: Around, private readonly home?: { sheet: string; c: number; r: number }) {}

  read(): Formula {
    this.expression();
    this.space();
    if (this.at < this.s.length) this.stop();
    this.out.push(this.s.slice(this.done));
    return { text: this.out.join(''), areas: this.areas, names: this.names, tables: this.tables, asked: this.asked, unknown: this.unknown, untold: this.untold, list: this.list };
  }

  private bad(why: string): never {
    throw new FormulaError(why);
  }
  /** Something is where it cannot be */
  private stop(): never {
    const rest = this.s.slice(this.at).trim();
    if (/^#/.test(rest) && /\d$/.test(this.s.slice(0, this.at))) this.bad('names what a formula fills (A1#), which cannot be written here. Name the cells, as A1:A20');
    this.bad(rest ? `cannot be read from "${rest.length > 40 ? `${rest.slice(0, 40)}…` : rest}" on` : 'is not a whole formula');
  }
  private take(re: RegExp): RegExpExecArray | null {
    re.lastIndex = this.at;
    const m = re.exec(this.s);
    if (m) this.at = re.lastIndex;
    return m;
  }
  private space(): boolean {
    return Boolean(this.take(SPACE)?.[0]);
  }
  private is(c: string): boolean {
    if (this.s[this.at] !== c) return false;
    this.at++;
    return true;
  }
  /** The text from `from` up to here stands differently in the file */
  private put(from: number, text: string): void {
    this.out.push(this.s.slice(this.done, from), text);
    this.done = this.at;
  }

  /** Values with operators between them */
  private expression(): Kind {
    let kind = this.term();
    while (this.take(OPERATOR)) {
      this.term();
      kind = 'value';
    }
    return kind;
  }

  /** One value, or the cells that several references make together: these bind before every operator */
  private term(): Kind {
    this.space();
    let signs = 0;
    while (this.is('-') || this.is('+')) signs++, this.space();
    let kind = this.operand();
    for (;;) {
      const gap = this.space();
      const c = this.s[this.at];
      if (c === ':') {
        // A1:INDEX(B:B,3): where it ends only Excel can say
        if (kind === 'value') this.stop();
        this.at++;
        if (this.operand() === 'value') this.stop();
        this.untold = true;
        kind = 'any';
      } else if (gap && c !== undefined && !/[-+*/^&=<>%,;)}]/.test(c)) {
        // The cells that two ranges have in common. Of two single cells it is an operator that was left out
        const from = this.at;
        const next = kind === 'value' ? 'value' : this.operand();
        if (next === 'value' || (kind === 'cell' && next === 'cell')) {
          this.at = from;
          this.stop();
        }
        kind = 'cells';
      } else break;
    }
    while (this.is('%')) signs++, this.space();
    return signs ? 'value' : kind;
  }

  private operand(): Kind {
    this.space();
    const from = this.at;
    const c = this.s[from];
    if (c === undefined) this.stop();
    if (this.is('(')) {
      let kind = this.expression();
      this.space();
      while (this.is(',')) {
        if (kind === 'value' || this.expression() === 'value') this.stop();
        kind = 'cells';
        this.space();
      }
      if (!this.is(')')) this.stop();
      return kind;
    }
    if (c === '{') return this.constants();
    if (this.take(TEXT)) return 'value';
    if (this.take(ERROR)) return /^#REF/i.test(this.s.slice(from)) ? 'any' : 'value';
    const sheet = this.sheet();
    const area = this.area(sheet);
    if (area) return area;
    if (sheet && this.take(ERROR)) return 'any';
    if (c === '[') return this.table('', from);
    if (!sheet && this.take(NUMBER)) return 'value';
    const word = this.take(WORD)?.[0];
    if (!word) this.stop();
    if (!sheet && this.is('(')) return this.call(word, from);
    if (this.s[this.at] === '[') return this.table(word, from);
    if (/^(TRUE|FALSE)$/i.test(word)) return 'value';
    if (!/^_xl(pm|eta)\./.test(word)) {
      if (this.around && CELL_LIKE.test(word) && columnNumber(word.replace(/\d+$/, '')) <= MAX_COLUMN) this.bad(`names ${word}, which is past the end of a sheet`);
      if (this.around && TWO_SHEETS.test(this.s.slice(this.at))) this.bad(`names a row of sheets in two parts. They stand in one pair of quotes: 'First:Last'!A1`);
      if (this.around && FUNCTIONS.has(word.toUpperCase()) && !this.around.names.has(word.toLowerCase())) this.bad(`names the function ${word.toUpperCase()} without its brackets`);
      this.names.push(word);
    }
    return 'any';
  }

  /** {1,2;3,4} */
  private constants(): Kind {
    this.at++;
    const wide: number[] = [0];
    for (;;) {
      this.space();
      const sign = this.is('-') || this.is('+');
      if (!(this.take(NUMBER) || (!sign && (this.take(TEXT) || this.take(ERROR) || /^(TRUE|FALSE)$/i.test(this.take(WORD)?.[0] ?? ''))))) this.stop();
      wide[wide.length - 1]++;
      this.space();
      if (this.is(';')) wide.push(0);
      else if (this.is('}')) break;
      else if (!this.is(',')) this.stop();
    }
    if (wide.some((n) => n !== wide[0])) this.bad('has a list in { } whose rows are not equally long');
    return 'value';
  }

  /** What stands before a !; the name of the sheet as its workbook has it */
  private sheet(): { name?: string; last?: string; outside?: boolean } | null {
    const from = this.at;
    const m = this.take(SHEET);
    if (!m) return null;
    const said = m[1]?.replace(/''/g, "'") ?? m[2];
    const link = /^\[(\d+)\]/.exec(said);
    if (link) {
      if (this.around && Number(link[1]) > this.around.links) this.bad(`points to another workbook ([${link[1]}]) that this one has no link to`);
      return { outside: true };
    }
    const names = said.split(':');
    if (!this.around) return { name: names[0], ...(names[1] ? { last: names[1] } : {}) };
    const real = names.map((n) => this.around!.sheets.find((s) => s.toLowerCase() === n.toLowerCase()) ?? this.bad(`names a sheet that is not there, "${n}". Its sheets: ${this.around!.sheets.join(', ')}`));
    const plain = real.every((n) => /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(n) && !/^([A-Za-z]{1,3}\d+|R\d*C?\d*|C\d*)$/i.test(n));
    this.put(from, `${plain ? real.join(':') : `'${real.join(':').replace(/'/g, "''")}'`}!`);
    return { name: real[0], ...(real[1] ? { last: real[1] } : {}) };
  }

  /** A sheet may stand before the other corner of a range too, and is the same one then */
  private sameSheet(name?: string): void {
    const m = this.take(SHEET);
    if (!m) return;
    const said = m[1]?.replace(/''/g, "'") ?? m[2];
    if (said.toLowerCase() === (name ?? this.home?.sheet)?.toLowerCase()) return;
    if (this.around) this.bad(`has a range from one sheet to another, ${name ?? 'this one'} and ${said}`);
    this.untold = true;
  }

  private area(sheet: ReturnType<Reader['sheet']>): Kind | null {
    const add = (r: Range, fixed: Area['fixed']): Kind => {
      if (!sheet?.outside) this.areas.push({ ...(sheet?.name ? { sheet: sheet.name } : {}), ...(sheet?.last ? { last: sheet.last } : {}), ...r, fixed });
      return r.c1 === r.c2 && r.r1 === r.r2 ? 'cell' : 'cells';
    };
    const cell = (): { c: number; r: number; cf: boolean; rf: boolean } | null => {
      const from = this.at;
      const m = this.take(CELL);
      if (!m) return null;
      const [c, r] = [columnNumber(m[2]), Number(m[4])];
      if (c <= MAX_COLUMN && r <= MAX_ROW) return { c, r, cf: m[1] !== '', rf: m[3] !== '' };
      this.at = from;
      return null;
    };
    const a = cell();
    if (a) {
      const from = this.at;
      const b = this.is(':') ? (this.sameSheet(sheet?.name), cell()) : null;
      if (!b) {
        this.at = from;
        return add({ c1: a.c, r1: a.r, c2: a.c, r2: a.r }, { c1: a.cf, r1: a.rf, c2: a.cf, r2: a.rf });
      }
      const [left, right] = a.c <= b.c ? [a, b] : [b, a];
      const [top, under] = a.r <= b.r ? [a, b] : [b, a];
      return add({ c1: left.c, r1: top.r, c2: right.c, r2: under.r }, { c1: left.cf, r1: top.rf, c2: right.cf, r2: under.rf });
    }
    const m = this.take(COLUMNS) ?? this.take(ROWS);
    if (!m) return null;
    const letters = /[A-Za-z]/.test(m[2]);
    const two = [m[2], m[4]].map((x) => (letters ? columnNumber(x) : Number(x)));
    if (Math.max(...two) > (letters ? MAX_COLUMN : MAX_ROW)) this.bad(`names ${m[0]}, which is past the end of a sheet`);
    const [from, to] = [Math.min(...two), Math.max(...two)];
    const fixed = two[0] <= two[1] ? [m[1] !== '', m[3] !== ''] : [m[3] !== '', m[1] !== ''];
    return letters ? add({ c1: from, r1: 1, c2: to, r2: MAX_ROW }, { c1: fixed[0], r1: true, c2: fixed[1], r2: true }) : add({ c1: 1, r1: from, c2: MAX_COLUMN, r2: to }, { c1: true, r1: fixed[0], c2: true, r2: fixed[1] });
  }

  private call(word: string, from: number): Kind {
    const name = word.replace(/^(?:_xl(?:fn|ws|udf)\.)+/i, '').toUpperCase();
    if (this.around) {
      if (ASKS_OUT.has(name)) this.bad('asks the web or another program for a value, which is not written');
      if (/^(LET|LAMBDA|MAP|REDUCE|SCAN|MAKEARRAY|ANCHORARRAY|SINGLE)$/.test(name)) this.bad(`uses ${name}, which cannot be written here. Write it without`);
    }
    const takes = FUNCTIONS.get(name);
    if (!takes && !this.around?.names.has(name.toLowerCase())) this.unknown.push(name);
    if (!takes && !/^(ANCHORARRAY|SINGLE|LET)$/.test(name)) this.untold = true;
    this.untold ||= UNTOLD.has(name);
    this.list ||= LISTS.has(name);
    if (this.around && takes) {
      const end = this.at;
      this.at = from + word.length;
      this.put(from, nameInFile(name));
      this.at = end;
    }
    let n = 0;
    /** Where the areas of each argument begin, and whether it is a single one */
    const parts: { from: number; single: boolean; named: boolean }[] = [];
    this.space();
    if (!this.is(')')) {
      for (;;) {
        n++;
        this.space();
        const [begin, areas, named] = [this.at, this.areas.length, this.names.length];
        // (an argument may be left out: IF(A1,,2))
        if (this.s[this.at] !== ',' && this.s[this.at] !== ')') this.expression();
        parts.push({ from: areas, single: this.areas.length === areas + 1 && /^[^()+*/&%^{}\s-]+$/.test(this.s.slice(begin, this.at).trim().replace(SHEETS, '')), named: this.names.length > named });
        this.space();
        if (this.is(')')) break;
        if (!this.is(',')) this.stop();
      }
    }
    if (/^(SUMIF|AVERAGEIF|LOOKUP)$/.test(name) && n === 3) this.asLarge(parts[name === 'LOOKUP' ? 1 : 0], parts[2]);
    if (this.around && takes && (n < takes[0] || n > takes[1])) this.bad(`gives ${name} ${n === 1 ? '1 argument' : `${n} arguments`}, and it takes ${takes[0] === takes[1] ? takes[0] : takes[1] === 255 ? `at least ${takes[0]}` : `${takes[0]} to ${takes[1]}`}`);
    // (INDEX, IF, CHOOSE, OFFSET and others give cells)
    return 'any';
  }

  /** SUMIF(A1:A9,">0",C1) adds up C1:C9: its last range is as large as the first, whatever is written */
  private asLarge(first: { from: number; single: boolean; named: boolean }, last: { from: number; single: boolean; named: boolean }): void {
    const [a, b] = [this.areas[first.from], this.areas[last.from]];
    const even = (x: Area) => x.fixed.c1 === x.fixed.c2 && x.fixed.r1 === x.fixed.r2;
    if (first.single && last.single && even(a)) {
      const [c2, r2] = [Math.min(MAX_COLUMN, b.c1 + a.c2 - a.c1), Math.min(MAX_ROW, b.r1 + a.r2 - a.r1)];
      if (c2 > b.c2) Object.assign(b, { c2, fixed: { ...b.fixed, c2: b.fixed.c1 } });
      if (r2 > b.r2) Object.assign(b, { r2, fixed: { ...b.fixed, r2: b.fixed.r1 } });
    } else if (first.single || last.single || first.named || last.named) this.untold = true;
  }

  /** Sales[Units], Sales[@Units], [@Units] in the table's own rows. In the file it has a longer form */
  private table(word: string, from: number): Kind {
    const open = this.at;
    let deep = 0;
    for (; this.at < this.s.length; this.at++) {
      const c = this.s[this.at];
      if (c === "'") this.at++;
      else if (c === '[') deep++;
      else if (c === ']' && --deep === 0) break;
    }
    if (deep) this.bad('has a bracket or a quote that is not closed');
    this.at++;
    const inside = this.s.slice(open + 1, this.at - 1);
    this.tables.push(word);
    this.asked.push(inside);
    if (!this.around) return 'cells';
    const h = this.home;
    const t = word ? this.around.tables.find((x) => x.name.toLowerCase() === word.toLowerCase()) : this.around.tables.find((x) => h && x.sheet === h.sheet && h.c >= x.at.c1 && h.c <= x.at.c2 && h.r >= x.at.r1 && h.r <= x.at.r2);
    if (!t) this.bad(word ? `names a table that is not there, "${word}"${this.around.tables.length ? `. Its tables: ${this.around.tables.map((x) => x.name).join(', ')}` : ''}` : `names a column of a table (${this.s.slice(from, this.at)}) from outside of one. Put the table's name before it`);
    if (!word) this.tables[this.tables.length - 1] = t.name;
    const column = (s: string): string => {
      const name = s.trim().replace(/'(.)/g, '$1');
      if (!t.columns.some((c) => c.toLowerCase() === name.toLowerCase())) this.bad(`names a column that the table ${t.name} does not have, "${name}". Its columns: ${t.columns.join(', ')}`);
      return `[${s.trim()}]`;
    };
    const special = (s: string): string | null => (/^#(All|Data|Headers|Totals|This Row)$/i.test(s.trim()) ? s.trim() : null);
    let text: string;
    if (!inside.trim()) text = '[]';
    else if (!/[[\]@]/.test(inside.replace(/'./g, ''))) text = special(inside) ? `[${special(inside)}]` : column(inside);
    else if (/^\s*@\s*$/.test(inside)) text = '[#This Row]';
    else {
      const parts: string[] = [];
      let rest = inside.replace(/^(\s*@)\s*([^[\s][^[\]]*)$/, '$1[$2]');
      for (let m = PIECE.exec(rest); m; m = PIECE.exec(rest)) {
        rest = rest.slice(m[0].length);
        if (m[2]) parts.push('[#This Row],');
        else if (m[3]) parts.push(m[3]);
        else parts.push(special(m[1]) ? `[${special(m[1])}]` : column(m[1]));
      }
      if (rest) this.bad(`cannot be read at ${this.s.slice(from, this.at)}`);
      text = `[${parts.join('')}]`;
    }
    this.put(from, t.name + text);
    return 'cells';
  }
}

/** The cells an area is when its formula is copied `dc` columns and `dr` rows further on */
export const moved = (a: Area, dc: number, dr: number): Range => ({ c1: a.c1 + (a.fixed.c1 ? 0 : dc), r1: a.r1 + (a.fixed.r1 ? 0 : dr), c2: a.c2 + (a.fixed.c2 ? 0 : dc), r2: a.r2 + (a.fixed.r2 ? 0 : dr) });

/** Whether a formula written to `where` counts on its own cell */
export const circular = (f: Formula, where: { sheet: string; c: number; r: number }): boolean => f.areas.some((a) => (a.sheet ?? where.sheet) === where.sheet && !a.last && where.c >= a.c1 && where.c <= a.c2 && where.r >= a.r1 && where.r <= a.r2);

