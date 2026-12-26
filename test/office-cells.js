// The cells of an Excel workbook (src/main/office: xlsx-edit, xlsx-write, formulas, recalc): which formulas are written and
// how they stand in the file, which texts are numbers, and which results of other formulas are still right after a change.
// Workbooks made at random are worked out here before and after a change, without the app's code.
// Run: npm run build && node test/office-cells.js [folder] [first seed] [how many]
const path = require('node:path');
const projectDir = process.argv[2] || path.join(__dirname, '..');
const { check, done, same } = require('./support/check.js');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { work } = dist('office/child.js');
const { Reader } = dist('office/formulas.js');
const { xlsx, cellsOf, esc } = require('./support/xlsx.js')(dist);

const [FIRST, MANY] = [Number(process.argv[3] ?? 1), Number(process.argv[4] ?? 400)];
const edit = (bytes, cells) => work({ do: 'edit', ext: 'xlsx', cells }, [bytes]);
/** What it says when it is not written, or its bytes */
const tried = async (bytes, cells) => {
  try {
    return await edit(bytes, cells);
  } catch (err) {
    return { error: err.message };
  }
};
const TABLE = '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Sales" displayName="Sales" ref="A1:C3"><autoFilter ref="A1:C3"/><tableColumns count="3"><tableColumn id="1" name="Region"/><tableColumn id="2" name="Net price"/><tableColumn id="3" name="Share"/></tableColumns></table>';
const letter = (c) => String.fromCharCode(64 + c);
const cell = (r, inside, more = '') => `<c r="${r}"${more}>${inside}</c>`;
const text = (r, s) => cell(r, `<is><t>${esc(s)}</t></is>`, ' t="inlineStr"');

async function formulas() {
  const book = xlsx(
    {
      Sales: { data: `<row r="1">${text('A1', 'Region')}${text('B1', 'Net price')}${text('C1', 'Share')}</row><row r="2">${text('A2', 'North')}${cell('B2', '<v>10</v>')}${cell('C2', '<f>Sales[[#This Row],[Net price]]/SUM(Sales[Net price])</f><v>0.25</v>')}</row><row r="3">${text('A3', 'South')}${cell('B3', '<v>30</v>')}</row>`, rels: [1] },
      'My data': `<row r="1">${cell('A1', '<v>1</v>')}</row>`,
    },
    { names: { Rate: "'My data'!$A$1" }, tables: { 1: TABLE } },
  );
  const inFile = async (f, at = 'E2') => {
    const got = await tried(book, [{ sheet: 'Sales', cell: at, value: f }]);
    return got.error ? got : { formula: cellsOf(got.bytes)[at].formula, notes: got.notes, unworked: got.unworked };
  };
  // What was accepted and made Excel call the whole file broken
  const BAD = {
    '=SUM(A1#)': /what a formula fills \(A1#\).*Name the cells/s, '=SUM(A1:)': /cannot be read from ":\)" on|cannot be read from "\)" on/, '=SUM(A1 B2,,)+*3': /cannot be read from "B2,,/, '=SUM(1,2)+*3': /cannot be read from "\*3" on/,
    '=A1 B1': /cannot be read from "B1" on/, '=1 2': /cannot be read/, '=A1,B1': /cannot be read from ",B1" on/, '=SUM(A1))': /not closed/, '=()': /cannot be read/, '=A1+': /not a whole formula/, '=*A1': /cannot be read/, '=@A1': /cannot be read/,
    '=IF(A1)': /gives IF 1 argument, and it takes 2 to 3/, '=ROUND(B2)': /gives ROUND 1 argument, and it takes 2/, '=VLOOKUP(A1,B:C)': /it takes 3 to 4/, '=TODAY(1)': /it takes 0/, '=SUM()': /it takes at least 1/, '=NOT()': /it takes 1/,
    '=SUM': /names the function SUM without its brackets/, '=Nope!A1': /names a sheet that is not there, "Nope"\. Its sheets: Sales, My data/, "='My dta'!A1": /"My dta"/, '=My data!A1': /not there, "data"/, '=[1]Sales!A1': /another workbook \(\[1\]\)/,
    '=Seles[Share]': /names a table that is not there, "Seles"\. Its tables: Sales/, '=SUM(Sales[Price])': /does not have, "Price"\. Its columns: Region, Net price, Share/, '=[@Share]': /from outside of one\. Put the table's name before it/,
    '={1,2;3}': /rows are not equally long/, '={A1}': /cannot be read/, '=SUM(A1;B1)': /parted with commas/, '=LET(x,1,x)': /uses LET, which cannot be written here/, '=LAMBDA(x,x)(1)': /uses LAMBDA/, '=A1048577': /names A1048577, which is past the end/, "=SUM(Sales:'My data'!A1)": /one pair of quotes: 'First:Last'!A1/, "=SUM(Sales!A1:'My data'!B2)": /from one sheet to another/, '=1:9999999': /past the end/,
    '="a"b"': /not closed|cannot be read/, '=A1==B1': /cannot be read from "=B1" on/, '=A1!B1': /names a sheet that is not there/, '=%5': /cannot be read/, '=#SPILL': /cannot be read/, "=cmd|'/c calc'!A0": /another program/,
  };
  for (const [f, why] of Object.entries(BAD)) {
    const got = await inFile(f);
    check(`1: ${f} is not written, and what is wrong with it is said`, why.test(got.error ?? '') && got.error.includes('Sales!E2'), got);
  }
  const GOOD = {
    '=SUM(B2:B3)*(1+Rate)': null, '=-B2^2%+.5e-3': null, '=IF(B2>=10,"a ""b"" ;c",)': null, "=sum('my DATA'!a1,Sales!$B$2)": "SUM('My data'!a1,Sales!$B$2)", '=B:B B2:C2': null, '=SUM((B2,B3),1)': null, "='My data'!A1:'My data'!B2": null, '=2*-B2:B3^-1': null, '=(A2:B3 B:B)%%': null,
    "=SUM('Sales:My data'!A1)": null, '=INDEX(B:B,2):B3': null, '=B2:INDEX(B:B,MATCH(1,B:B,0))': null, '={1,-2;"x",TRUE}': null, '=IFERROR(VLOOKUP("x",$A:$C,2,FALSE),#N/A)': null, '=3:4 A:A': null, '=TRUE': null, '=#REF!+1': null,
    '=SUM(Sales[Net price])': null, '=SUM(sales[[#Data],[Net price]:[Share]])': 'SUM(Sales[[#Data],[Net price]:[Share]])', '=Sales[@[Net price]]*2': 'Sales[[#This Row],[Net price]]*2', '=Sales[@Share]': 'Sales[[#This Row],[Share]]', '=COUNTA(Sales[#Headers])': null,
    '=STDEV.S(B2:B3)+NORM.S.DIST(1,TRUE)': '_xlfn.STDEV.S(B2:B3)+_xlfn.NORM.S.DIST(1,TRUE)', '=IFS(B2>1,"x",TRUE,"y")&TEXTJOIN(",",TRUE,A2:A3)': '_xlfn.IFS(B2>1,"x",TRUE,"y")&_xlfn.TEXTJOIN(",",TRUE,A2:A3)', '=XLOOKUP(1,B:B,A:A)': '_xlfn.XLOOKUP(1,B:B,A:A)',
    '=NETWORKDAYS.INTL(B2,B3)': null, '=_xlfn.CONCAT(A2:A3)': '_xlfn.CONCAT(A2:A3)', '=concat(A2:A3)': '_xlfn.CONCAT(A2:A3)', '=UNIQUE(FILTER(A2:A3,B2:B3>1))': '_xlfn.UNIQUE(_xlfn._xlws.FILTER(A2:A3,B2:B3>1))', '=CEILING(B2,1)+LOG10(B2)+ATAN2(1,2)': null, '=B2 + \n B3': null,
  };
  for (const [f, wanted] of Object.entries(GOOD)) {
    const got = await inFile(f);
    // (one that may fill more cells than its own can change every other)
    check(`1: ${JSON.stringify(f)} is written`, got.formula === (wanted ?? f.slice(1)) && same(got.notes, []) && got.unworked === (/LOOKUP\(1|UNIQUE/.test(f) ? 2 : 1), got);
  }
  let got = await inFile('=[@[Net price]]*2', 'C3');
  check('1: a column of its own table needs no name', got.formula === 'Sales[[#This Row],[Net price]]*2', got);
  got = await inFile('=[@[Net price]]*2', 'C4');
  check('1: … also in a row that the table grows by', got.formula === 'Sales[[#This Row],[Net price]]*2', got);
  got = await inFile('=MYSUM(B2)+Nothing+FOO.BAR()');
  check('1: a function and a name that nobody knows are written, and said', got.formula === 'MYSUM(B2)+Nothing+FOO.BAR()' && same(got.notes, ['Excel has no function MYSUM, FOO.BAR: a cell with it shows #NAME?.', 'This workbook has nothing of the name Nothing: a formula with it shows #NAME?.']), got);
  got = await inFile('=SUM(E1:E9)');
  check('1: a formula that reads its own cell is said', same(got.notes, ['The formula in Sales!E2 reads its own cell, which Excel warns of.']), got);

  // Made from what a formula is made of, each has to be read, to its last character, and come back as it was
  let seed = FIRST * 7919;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const make = (deep) =>
    deep <= 0
      ? pick(['1', '2.5', '1E+3', '"a ""b"""', 'A1', '$B$2', 'B2:C3', 'A:A', '$3:4', "'My data'!A1:B2", 'Sales!A1', 'Rate', 'TRUE', '#N/A', 'Sales[Share]', '{1,2;3,4}', 'Sales[#All]'])
      : pick([
          () => `${make(deep - 1)}${pick(['+', '-', '*', '/', '^', '&', '=', '<>', '<=', '>', ' + '])}${make(deep - 1)}`,
          () => `(${make(deep - 1)})`,
          () => `-${make(deep - 1)}`,
          () => `${make(deep - 1)}%`,
          () => `IF(${make(deep - 1)},${make(deep - 1)}${pick(['', ',', `, ${make(deep - 1)}`])})`,
          () => `SUM(${make(deep - 1)}, ${make(deep - 1)})`,
          () => `INDEX(B2:C9,${make(deep - 1)}):C3`,
          () => `SUM(B2:C3 ${pick(['C:C', '2:2', 'C1:C9'])})`,
        ])();
  const around = { sheets: ['Sales', 'My data'], names: new Set(['rate']), tables: [{ name: 'Sales', sheet: 'Sales', at: { c1: 1, r1: 1, c2: 3, r2: 3 }, columns: ['Region', 'Net price', 'Share'] }], links: 0, macros: false };
  const off = [];
  for (let i = 0; i < MANY * 5; i++) {
    const f = make(1 + (i % 4));
    for (const args of [[f], [f, around, { sheet: 'Sales', c: 9, r: 9 }]]) {
      try {
        const read = new Reader(...args).read();
        if (read.text !== f || read.unknown.length) off.push([f, read]);
      } catch (err) {
        off.push([f, err.message]);
      }
    }
  }
  check(`1: ${MANY * 5} formulas made at random are read and stay as they are`, !off.length, off.slice(0, 5));
}

async function values() {
  const FORMATS = ['@', '[Red]yyyy-mm-dd', '[$USD] #,##0.00', '#,##0.00', 'd mmm yy', '"day "0'];
  const data = `<row r="1">${text('A1', 'Id')}${text('B1', 'Units')}</row><row r="2">${text('A2', '0049')}${cell('B2', '<v>3</v>')}<c r="C2" s="1"/><c r="D2" s="2"/><c r="E2" s="3"/><c r="F2" s="4"><v>1</v></c><c r="G2" s="5"/><c r="H2" s="6"><v>4</v></c></row>`;
  const book = xlsx({ S: data }, { formats: FORMATS });
  const got = async (cells) => {
    const r = await edit(book, cells);
    return { ...r, cells: cellsOf(r.bytes) };
  };
  let r = await got([{ cell: 'B2', value: '7' }, { cell: 'B3', value: '-12.5' }, { cell: 'B4', value: '1.10' }, { cell: 'E3', value: '0.5' }]);
  check('2: a number in quotes is a number', same(['B2', 'B3', 'B4', 'E3'].map((c) => [r.cells[c].type, r.cells[c].value]), [['', 7], ['', -12.5], ['', 1.1], ['', 0.5]]), r.cells);
  check('2: … and when zeros at its end go, that is said', same(r.notes, ["S!B4 got a number, though it was given in quotes, so zeros at its end do not show. If it is a text, put a ' before it."]), r.notes);
  const NAMES = ['007', '+49301234', '4006381333931', '1,200', '1 200', '12 kg', "'42", '1e5', '--1', '.5', '3-4'];
  r = await got([{ cell: 'J2', value: NAMES[0] }, ...NAMES.slice(1).map((value, i) => ({ cell: `J${i + 4}`, value }))]);
  check('2: what is more likely a name stays a text, to the letter', same([r.cells.J2, ...NAMES.slice(1).map((_, i) => r.cells[`J${i + 4}`])].map((c) => [c.type, c.value]), NAMES.map((n) => ['s', n.replace(/^'/, '')])), r.cells);
  r = await got([{ cell: 'C2', value: '42' }, { cell: 'A3', value: '50' }, { cell: 'K2', value: '42', format: '@' }]);
  check('2: in a cell that is formatted as text, and under names made of digits', same(['C2', 'A3', 'K2'].map((c) => [c, r.cells[c].type, r.cells[c].value]), [['C2', 's', '42'], ['A3', 's', '50'], ['K2', 's', '42']]), r.cells);
  r = await got([{ cell: 'M2', rows: [['0049', '3'], ['50', '4'], ['North', '5']] }]);
  check('2: rows: a column of names keeps them, one of numbers does not', same(['M2', 'M3', 'N2', 'N3', 'N4'].map((c) => r.cells[c].value), ['0049', '50', 3, 4, 5]), r.cells);
  r = await got([{ cell: 'B2', value: '1,200 EUR' }, { cell: 'E2', value: '5 pcs' }, { cell: 'F2', value: 'none' }, { cell: 'B9', value: '12 kg' }]);
  check('2: a text in the cell of a number is said', r.notes.length === 1 && r.notes[0].startsWith('A text is now in S!B2, S!E2, where a number was.'), r.notes);

  r = await got([{ cell: 'D2', value: '2026-03-04' }, { cell: 'G2', value: '2026-03-04' }, { cell: 'E2', value: '2026-03-04' }, { cell: 'H2', value: '2026-03-04 13:30' }, { cell: 'F2', value: '2026-03-04' }]);
  const looks = dist('office/zip.js').Zip.read(r.bytes).text('xl/styles.xml');
  const formatOf = (c) => {
    const xf = [...looks.replace(/^[^]*<cellXfs/, '').matchAll(/<xf [^>]*numFmtId="(\d+)"/g)][Number(r.cells[c].look)][1];
    return new RegExp(`numFmtId="${xf}" formatCode="([^"]*)"`).exec(looks)?.[1] ?? xf;
  };
  check('3: a date keeps the look of a date that the cell has', formatOf('D2') === '[Red]yyyy-mm-dd' && formatOf('G2') === 'd mmm yy', [formatOf('D2'), formatOf('G2')]);
  const early = await edit(xlsx({ S: `<row r="1">${cell('A1', '<v>1</v>')}</row>` }, { mac: true }), [{ cell: 'A1', value: '1903-05-06' }, { cell: 'A2', value: '2026-03-04' }]);
  const [first, second] = [cellsOf(early.bytes).A1, cellsOf(early.bytes).A2];
  check('3: a workbook that counts its days from 1904 has none before that: the date stays a text', first.type === 's' && first.value === '1903-05-06' && second.value === 46085 - 1462, [first, second]);
  check('3: in the look of money, or beside the word "day", it gets one of its own', ['E2', 'F2', 'H2'].every((c) => /^(14|22)$/.test(formatOf(c))) && r.cells.D2.value === 46085, ['E2', 'F2', 'H2'].map(formatOf));

  const made = await work({ do: 'xlsx', title: 'x', author: 'a', date: '2026-01-01T00:00:00Z', sheets: [{ name: 'A', rows: [['Year', '2025', '2026'], ['North', '10', 20], ['South', '30.5', '']], columns: [null, null, { format: '0.0' }] }, { name: 'B', rows: [['Nr', 'Sum'], ['0012', '=A!B2'], ['13', '=SUM(A!B2:B3)']] }] }, []);
  const [a, b] = [cellsOf(made.bytes, 1), cellsOf(made.bytes, 2)];
  check('2: a new workbook: numbers under a head of texts', same([a.B1.value, a.B2.value, a.C2.value, a.B3.value], ['2025', 10, 20, 30.5]) && b.A3.value === '13' && b.A3.type === 's', { a, b });
}

// ---------- Results that stay ----------

const NAMES = ['Data', 'Two words', 'Last'];
const quoted = (s) => (/ /.test(NAMES[s]) ? `'${NAMES[s]}'` : NAMES[s]);

/** A workbook made at random whose formulas read cells of rows before their own (or after, `down`), or of sheets that come later in `order` */
function randomBook(random) {
  const int = (n) => Math.floor(random() * n);
  const pick = (list) => list[int(list.length)];
  const [ROWS, COLUMNS] = [4 + int(12), 3 + int(5)];
  const down = random() < 0.5;
  const order = random() < 0.5 ? [0, 1, 2] : [2, 0, 1];
  const cells = NAMES.map(() => new Map());
  const names = {};
  const model = { ROWS, COLUMNS, cells, names, order, down };
  /** Somewhere this cell may read from: another sheet that comes before, or this one's rows before */
  const from = (s, r) => {
    const others = order.slice(0, order.indexOf(s));
    const before = down ? ROWS - r : r - 1;
    if (others.length && (!before || random() < 0.35)) return { s: pick(others), lo: 1, hi: ROWS, other: true };
    return before ? { s, lo: down ? r + 1 : 1, hi: down ? ROWS : r - 1 } : null;
  };
  const area = (s, r, wide) => {
    const f = from(s, r);
    if (!f) return null;
    const [r1, r2] = [f.lo + int(f.hi - f.lo + 1), f.lo + int(f.hi - f.lo + 1)].sort((a, b) => a - b);
    const [c1, c2] = [1 + int(COLUMNS), 1 + int(COLUMNS)].sort((a, b) => a - b);
    const at = wide ? { s: f.s, c1, r1, c2, r2 } : { s: f.s, c1, r1, c2: c1, r2: r1 };
    if (wide && f.other && random() < 0.2) return { at: { ...at, r1: 1, r2: ROWS }, text: `${quoted(f.s)}!${letter(c1)}:${letter(c2)}` };
    const d = () => (random() < 0.3 ? '$' : '');
    return { at, text: `${f.other || random() < 0.1 ? `${quoted(f.s)}!` : ''}${d()}${letter(c1)}${d()}${r1}${wide ? `:${d()}${letter(c2)}${d()}${r2}` : ''}` };
  };
  const all = (at, get) => {
    let n = 0;
    for (let r = at.r1; r <= at.r2; r++) for (let c = at.c1; c <= at.c2; c++) n += get(at.s, c, r);
    return n;
  };
  model.formula = (s, r) => {
    const [a, b, w] = [area(s, r, false), area(s, r, false), area(s, r, true)];
    if (!a || !b || !w) return null;
    const k = 1 + int(9);
    const one = (x, get) => get(x.at.s, x.at.c1, x.at.r1);
    const kinds = [
      { text: `${a.text}+${b.text}*${k}`, reads: [a.at, b.at], run: (get) => one(a, get) + one(b, get) * k },
      { text: `SUM(${w.text})-${a.text}`, reads: [w.at, a.at], run: (get) => all(w.at, get) - one(a, get) },
      { text: `SUM(${w.text},${k})`, reads: [w.at], run: (get) => all(w.at, get) + k },
      { text: `IF(${a.text}>${k},SUM(${w.text}),${b.text})`, reads: [a.at, b.at, w.at], run: (get) => (one(a, get) > k ? all(w.at, get) : one(b, get)) },
      { text: `"${w.text}"&""=""`, reads: [], run: () => 0, bool: true },
    ];
    if (random() < 0.08) kinds.push({ text: `SUM(OFFSET(${a.text},0,0))`, reads: [a.at], run: (get) => one(a, get), untold: true });
    if (random() < 0.08) kinds.push({ text: `INDIRECT("${a.text.includes('!') ? a.text : `${quoted(s)}!${a.text}`}")*2`, reads: [a.at], run: (get) => one(a, get) * 2, untold: true });
    for (const [name, x] of Object.entries(names)) if (order.indexOf(x.s) < order.indexOf(s)) kinds.push({ text: `SUM(${name})+${a.text}`, reads: [x, a.at], run: (get) => all(x, get) + one(a, get) });
    return pick(kinds);
  };
  for (const n of ['Rate', 'Block']) {
    const [r1, r2] = [1 + int(ROWS), 1 + int(ROWS)].sort((a, b) => a - b);
    const c = 1 + int(COLUMNS);
    names[n] = { s: order[int(2)], c1: c, r1, c2: c, r2: n === 'Rate' ? r1 : r2 };
  }
  for (const s of order) {
    for (let r = 1; r <= ROWS; r++) {
      for (let c = 1; c <= COLUMNS; c++) {
        const luck = random();
        const f = luck < 0.4 ? model.formula(s, r) : null;
        if (f) cells[s].set(`${letter(c)}${r}`, { f });
        else if (luck < 0.85) cells[s].set(`${letter(c)}${r}`, { n: int(50) });
        else if (luck < 0.9) cells[s].set(`${letter(c)}${r}`, { t: 'a & b' });
      }
    }
    // A formula copied over a few cells of a row, which share it
    const r = 1 + int(ROWS);
    const a = area(s, r, false);
    if (a && !a.text.includes('$') && !a.text.includes('!') && a.at.c1 + 2 <= COLUMNS) for (let i = 0; i < 3; i++) cells[s].set(`${letter(1 + i)}${r}`, { f: { text: i ? null : `${a.text}+${7}`, whole: `${letter(a.at.c1 + i)}${a.at.r1}+7`, reads: [{ ...a.at, c1: a.at.c1 + i, c2: a.at.c1 + i }], run: (get) => get(s, a.at.c1 + i, a.at.r1) + 7, shared: true } });
  }
  return model;
}

/** What each cell comes to */
function results(cells) {
  const done = cells.map(() => new Map());
  const get = (s, c, r) => {
    const at = `${letter(c)}${r}`;
    if (done[s].has(at)) return done[s].get(at);
    const x = cells[s].get(at);
    const v = !x || x.t !== undefined ? 0 : x.f ? x.f.run(get) : x.n;
    done[s].set(at, v);
    return v;
  };
  cells.forEach((m, s) => m.forEach((_, at) => get(s, at.charCodeAt(0) - 64, Number(at.slice(1)))));
  return done;
}

async function random() {
  const { Zip } = dist('office/zip.js');
  const off = [];
  let [kept, gone, needless] = [0, 0, 0];
  for (let seed = FIRST; seed < FIRST + MANY; seed++) {
    let state = seed * 2654435761;
    const next = () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const model = randomBook(next);
    const { cells, names, ROWS, COLUMNS } = model;
    const before = results(cells);
    const xml = cells.map((m, s) => {
      let out = '';
      for (let r = 1; r <= ROWS; r++) {
        let row = '';
        for (let c = 1; c <= COLUMNS; c++) {
          const at = `${letter(c)}${r}`;
          const x = m.get(at);
          if (!x) continue;
          if (x.t !== undefined) row += text(at, x.t);
          else if (!x.f) row += cell(at, `<v>${x.n}</v>`);
          else if (x.f.shared) row += cell(at, `${x.f.text ? `<f t="shared" ref="A${r}:C${r}" si="0">${esc(x.f.text)}</f>` : '<f t="shared" si="0"/>'}<v>${before[s].get(at)}</v>`);
          else row += cell(at, `<f>${esc(x.f.text)}</f><v>${before[s].get(at)}</v>`, x.f.bool ? ' t="b"' : '');
        }
        if (row) out += `<row r="${r}">${row}</row>`;
      }
      return out;
    });
    const range = (x) => `${quoted(x.s)}!$${letter(x.c1)}$${x.r1}:$${letter(x.c2)}$${x.r2}`;
    const bytes = xlsx(Object.fromEntries(NAMES.map((n, i) => [n, xml[i]])), { names: Object.fromEntries(Object.entries(names).map(([n, x]) => [n, range(x)])) });
    const old = NAMES.map((_, i) => cellsOf(bytes, i + 1));

    const after = cells.map((m) => new Map(m));
    const edits = new Map();
    for (let i = 0; i < 1 + Math.floor(next() * 4); i++) {
      const [s, c, r] = [Math.floor(next() * 3), 1 + Math.floor(next() * COLUMNS), 1 + Math.floor(next() * ROWS)];
      const f = next() < 0.3 ? model.formula(s, r) : null;
      const at = `${letter(c)}${r}`;
      if (f) after[s].set(at, { f });
      else if (next() < 0.15) after[s].delete(at);
      else after[s].set(at, { n: Math.floor(next() * 90) });
      const x = after[s].get(at);
      edits.set(`${s}!${at}`, { sheet: NAMES[s], cell: at, value: x ? (x.f ? `=${x.f.text}` : x.n) : null });
    }
    const got = await tried(bytes, [...edits.values()]);
    if (got.error) {
      off.push([seed, got.error]);
      continue;
    }
    const now = results(after);
    // Which formulas a change reaches, told from what they are made of
    const reached = after.map(() => new Map());
    const reach = (s, at) => {
      if (edits.has(`${s}!${at}`)) return true;
      const has = reached[s].get(at);
      if (has !== undefined) return has;
      const f = after[s].get(at)?.f;
      let yes = Boolean(f?.untold);
      if (f && !yes) for (const a of f.reads) for (let r = a.r1; r <= a.r2 && !yes; r++) for (let c = a.c1; c <= a.c2 && !yes; c++) yes = reach(a.s, `${letter(c)}${r}`);
      reached[s].set(at, yes);
      return yes;
    };
    let without = 0;
    NAMES.forEach((_, s) => {
      const file = cellsOf(got.bytes, s + 1);
      for (const at of new Set([...after[s].keys(), ...Object.keys(file)])) {
        const [x, y] = [after[s].get(at), file[at]];
        if (!x) {
          if (y && (y.formula !== null || y.value !== null)) off.push([seed, NAMES[s], at, 'is not empty', y]);
        } else if (!y) off.push([seed, NAMES[s], at, 'is gone']);
        else if (x.f) {
          const wanted = x.f.shared ? x.f.whole : x.f.text;
          const has = y.shared !== null && !y.formula ? wanted : y.formula;
          if (has !== wanted) off.push([seed, NAMES[s], at, 'has another formula', y, wanted]);
          if (y.value === null) {
            without++;
            gone++;
            if (!reach(s, at)) needless++, off.push([seed, NAMES[s], at, 'lost a result that was right', y]);
          } else {
            kept++;
            if (Number(y.value) !== now[s].get(at)) off.push([seed, NAMES[s], at, 'has a wrong result', y, now[s].get(at)]);
            if (reach(s, at)) off.push([seed, NAMES[s], at, 'has the result from before', y]);
          }
        } else if (!edits.has(`${s}!${at}`) && y.xml !== old[s][at].xml) off.push([seed, NAMES[s], at, 'is another text', y.xml, old[s][at].xml]);
        else if (x.n !== undefined && y.value !== x.n) off.push([seed, NAMES[s], at, 'has another number', y, x.n]);
      }
    });
    if (got.unworked !== without) off.push([seed, 'says', got.unworked, 'have no result, and it is', without]);
    if (!/fullCalcOnLoad="1"/.test(Zip.read(got.bytes).text('xl/workbook.xml'))) off.push([seed, 'is not worked out when it is opened']);
  }
  check(`4: ${MANY} workbooks made at random: a result stays when nothing it is made of changed, and only then (${kept} stayed, ${gone} went)`, !off.length && kept > MANY && gone > MANY, off.slice(0, 5));
}

async function results2() {
  // Not made at random: what fills several cells, and what leads round in a circle
  const row = (r, s) => `<row r="${r}">${s}</row>`;
  const value = (r, f, v, more = '') => cell(r, `<f${more}>${esc(f)}</f><v>${v}</v>`);
  const book = (data, more) => xlsx({ S: data, T: row(1, cell('A1', '<v>5</v>') + value('B1', 'S!E9', 0) + value('C1', 'A1*2', 10)) }, more);
  const left = async (bytes, cells, sheet = 1) => {
    const got = cellsOf((await edit(bytes, cells)).bytes, sheet);
    return Object.entries(got).filter(([, c]) => c.value !== null).map(([at]) => at).join(' ');
  };
  const array = book(row(1, cell('A1', '<v>1</v>') + value('B1', 'A1:A2*2', 2, ' t="array" ref="B1:B2"') + value('C1', 'B2+1', 5) + value('D1', '7+1', 8)) + row(2, cell('A2', '<v>2</v>') + cell('B2', '<v>4</v>')));
  check('5: an array formula: all the cells it fills, and what reads one of them', (await left(array, [{ cell: 'A2', value: 3 }])) === 'A1 D1 A2', await left(array, [{ cell: 'A2', value: 3 }]));
  check('5: … and none of it when nothing it reads changed', (await left(array, [{ cell: 'H9', value: 3 }])) === 'A1 B1 C1 D1 A2 B2 H9', await left(array, [{ cell: 'H9', value: 3 }]));
  const round = book(row(1, value('A1', 'B1', 0) + value('B1', 'A1', 0) + value('C1', 'A1+D1', 0) + cell('D1', '<v>1</v>') + value('E1', 'D1', 1)));
  check('5: formulas that read each other come to an end', (await left(round, [{ cell: 'B1', value: 2 }])) === 'B1 D1 E1', await left(round, [{ cell: 'B1', value: 2 }]));
  const long = book(Array.from({ length: 3000 }, (_, i) => row(i + 1, i ? value(`A${i + 1}`, `SUM(A$1:A${i})`, 1) + value(`B${i + 1}`, `B$1+${i}`, 1) : cell('A1', '<v>1</v>') + cell('B1', '<v>1</v>'))).join(''));
  const t = Date.now();
  check('5: a long chain of sums', (await left(long, [{ cell: 'A1', value: 2 }])).split(' ').filter((c) => c[0] === 'A').join() === 'A1' && Date.now() - t < 20_000, Date.now() - t);
  const strange = book(row(1, cell('A1', '<v>1</v>') + value('B1', 'SOMETHING(1)', 0) + value('C1', '1 + + ? 2', 0) + value('D1', 'Nameless*2', 0) + value('E1', '[1]Other!A1', 3) + value('F1', 'NOW()', 3) + value('G1', 'PI()', 3)));
  check('5: what cannot be told counts as changed', (await left(strange, [{ cell: 'A1', value: 2 }])) === 'A1 E1 G1', await left(strange, [{ cell: 'A1', value: 2 }]));
  // The third range of these is as large as the first, whatever is written
  const wider = book(row(1, cell('A1', '<v>1</v>') + cell('C1', '<v>1</v>') + value('E1', 'SUMIF(A1:A3,">0",C1)', 3) + value('F1', 'AVERAGEIF(A1:A3,">0",C$1:C$2)', 1) + value('G1', 'SUMIF(A1:A3,">0",C1:C3)', 3) + value('H1', 'SUMIF(Short,">0",Rate)', 1) + value('I1', 'SUMIF(A1:A2,">0",C1)', 2) + value('J1', 'SUMIF(A1:A3,">0")', 3)) + row(3, cell('C3', '<v>1</v>')), { names: { Short: 'S!$A$1:$A$3', Rate: 'S!$C$1' } });
  check('5: SUMIF adds cells that it does not name', (await left(wider, [{ cell: 'C3', value: 2 }])) === 'A1 C1 I1 J1 C3', await left(wider, [{ cell: 'C3', value: 2 }]));
  const spill = book(row(1, cell('A1', '<v>1</v>') + value('B1', '_xlfn.UNIQUE(A1:A9)', 1, ' t="array" ref="B1"') + value('C1', 'PI()', 3)));
  check('5: what a function fills nobody knows before it is worked out', (await left(spill, [{ cell: 'A1', value: 2 }])) === 'A1' && (await left(spill, [{ cell: 'H1', value: 2 }])) === 'A1 B1 C1 H1', await left(spill, [{ cell: 'H1', value: 2 }]));
  check('5: another sheet', (await left(array, [{ cell: 'E9', value: 3 }], 2)) === 'A1 C1', await left(array, [{ cell: 'E9', value: 3 }], 2));
  const grows = xlsx({ S: { data: row(1, text('A1', 'Region') + text('B1', 'Net price') + text('C1', 'Share')) + row(2, text('A2', 'x') + cell('B2', '<v>1</v>')) + row(3, text('A3', 'y') + cell('B3', '<v>2</v>') + value('G3', 'SUM(Sales[Net price])', 3) + value('H3', 'SUM(B2:B3)', 3)), rels: [1] } }, { tables: { 1: TABLE } });
  check('5: a table that grows', (await left(grows, [{ cell: 'B4', value: 3 }])) === 'A1 B1 C1 A2 B2 A3 B3 H3 B4', await left(grows, [{ cell: 'B4', value: 3 }]));
}

/** More formulas than are followed: through the process that has 1 GB, as the app does it */
async function many() {
  const { officeRun } = dist('office/run.js');
  const ROWS = 60_000;
  let data = '';
  for (let r = 1; r <= ROWS; r++) data += `<row r="${r}">${cell(`A${r}`, '<v>1</v>')}${[2, 3, 4, 5, 6].map((c) => cell(`${letter(c)}${r}`, `<f>${r > 1 ? `${letter(c)}${r - 1}+A${r}` : 'A1'}</f><v>1</v>`)).join('')}</row>`;
  const got = await officeRun({ do: 'edit', ext: 'xlsx', cells: [{ cell: 'A5', value: 5 }] }, [xlsx({ S: data })]).catch((err) => ({ error: err.message }));
  check(`5: ${(ROWS * 5).toLocaleString('en-US')} formulas: all of their results go, and it is said`, got.unworked === ROWS * 5 && got.bytes?.length > 0, got.error ?? got.unworked);
}

// ---------- Tables ----------

/** Head and rows of a table from A1 on, and what stands under it; numbers, texts and "=formula|its result" */
const sheetOf = (rows) =>
  rows
    .map((row, i) => {
      const cells = row.map((v, c) => {
        const at = `${letter(c + 1)}${i + 1}`;
        if (v === null) return '';
        if (typeof v === 'number') return cell(at, `<v>${v}</v>`);
        if (v === '<look>') return `<c r="${at}" s="1"/>`;
        const f = /^=(.*)\|(.*)$/.exec(v);
        return f ? cell(at, `<f>${esc(f[1])}</f><v>${f[2]}</v>`) : text(at, v);
      });
      return cells.join('') ? `<row r="${i + 1}">${cells.join('')}</row>` : '';
    })
    .join('');
const tableXml = (id, name, ref, columns, more = '') => `<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="${id}" name="${name}" displayName="${name}" ref="${ref}"${more}><autoFilter ref="${ref}"/><tableColumns count="${columns.length}">${columns.map((c, i) => `<tableColumn id="${i + 1}" name="${c}"/>`).join('')}</tableColumns></table>`;

async function tables() {
  const HEAD = [['Region', 'Amount'], ['North', 10], ['South', 20]];
  const book = (under, more = {}) => xlsx({ Sales: { data: sheetOf([...(more.head ?? HEAD), ...under]), rels: [1, ...(more.second ? [2] : [])] }, Other: sheetOf([[1]]) }, { names: more.names, formats: ['0.0'], tables: { 1: tableXml(1, 'Sales1', more.ref ?? 'A1:B3', (more.head ?? HEAD)[0], more.attrs), ...(more.second ? { 2: more.second } : {}) } });
  const refsOf = (bytes) => {
    const z = dist('office/zip.js').Zip.read(bytes);
    return [1, 2].map((n) => /<table [^>]*? ref="([^"]*)"/.exec(z.has(`xl/tables/table${n}.xml`) ? z.text(`xl/tables/table${n}.xml`) : '')?.[1]).filter(Boolean).join(' ');
  };
  const total = '=SUM(Sales1[Amount])';
  const TRIES = [
    // [what, the rows under the table, the change, the table after it, what is said]
    ['the total is called something else', [['Total', `${total}|30`]], [{ cell: 'A4', value: 'Total 2026' }], 'A1:B3', []],
    ['the look of the total', [['Total', `${total}|30`]], [{ cell: 'B4', value: total, format: '#,##0.00' }], 'A1:B3', []],
    ['a row before the total, which moves down', [['Total', `${total}|30`]], [{ cell: 'A4', rows: [['East', 30], ['Total', total]] }], 'A1:B3', [/^Row 4 is not in the table Sales1, since it held something before/]],
    ['… of a total that names the cells', [['Total', '=SUM(B2:B3)|30']], [{ cell: 'A4', rows: [['East', 30], ['Total', '=SUM(B2:B4)']] }], 'A1:B3', [/^Row 4 is not in the table/]],
    ['a total where nothing was', [], [{ cell: 'A4', rows: [['Total', total]] }], 'A1:B3', []],
    ['… that names the cells', [], [{ cell: 'A4', rows: [['Total', '=SUM(B2:B3)']] }], 'A1:B3', []],
    ['… or all of the table', [], [{ cell: 'A4', rows: [['Rows', '=COUNTA(Sales1)']] }], 'A1:B3', []],
    ['… or a name for its column', [], [{ cell: 'A4', rows: [['Total', '=SUM(Amounts)']] }], 'A1:B3', [], { names: { Amounts: 'Sales1[Amount]' } }],
    ['… or another cell that has the total', [[null, null, null, `${total}|30`]], [{ cell: 'A4', rows: [['Total', '=D4*2']] }], 'A1:B3', []],
    ['a row and the total', [], [{ cell: 'A4', rows: [['East', 30], ['Total', total]] }], 'A1:B4', [/^The table Sales1 grew to A1:B4/]],
    ['one row', [], [{ cell: 'A4', rows: [['East', 30]] }], 'A1:B4', [/^The table Sales1 grew to A1:B4/]],
    ['… where cells have a look and nothing in them', [['<look>', '<look>']], [{ cell: 'A4', rows: [['East', 30]] }], 'A1:B4', [/grew/]],
    ['three rows, with cells beside the table', [], [{ cell: 'A4', rows: [['East', 30, 'x'], ['West', 40], ['Hill', 50]] }], 'A1:B6', [/grew to A1:B6/]],
    ['a row that is not right under it', [], [{ cell: 'A5', rows: [['East', 30]] }], 'A1:B3', []],
    ['a note under a row that is there', [['Note', null]], [{ cell: 'B4', value: 5 }], 'A1:B3', []],
    ['one emptied', [['Note', null]], [{ cell: 'A4', value: null }], 'A1:B3', []],
    ['the second table begins right under it: its head', [['Name', 'Age'], ['Ann', 3]], [{ cell: 'A4', value: 'Full name' }], 'A1:B3 A4:B5', [], { second: tableXml(2, 'Ages', 'A4:B5', ['Name', 'Age']) }],
    ['the second table begins one row further on', [[null, null], ['Name', 'Age'], ['Ann', 3]], [{ cell: 'A4', rows: [['East', 30]] }, { cell: 'A6', value: 'Bob' }], 'A1:B4 A5:B6', [/The table Sales1 grew to A1:B4/], { second: tableXml(2, 'Ages', 'A5:B6', ['Name', 'Age']) }],
    ['a table with a row for totals', [['Total', `${total}|20`]], [{ cell: 'A5', rows: [['East', 30]] }], 'A1:B4', [], { attrs: ' totalsRowCount="1"', ref: 'A1:B4' }],
  ];
  for (const [what, under, cells, ref, says, more] of TRIES) {
    const got = await tried(book(under, more), cells);
    const now = got.error ?? refsOf(got.bytes);
    check(`7: ${what}: ${now}`, now === ref && got.notes.length === says.length && says.every((w, i) => w.test(got.notes[i])), { now, notes: got.notes });
  }
  // What the answer tells to do for a row before the total does it
  const before = [{ cell: 'A4', rows: [['East', 30], ['Total', total]] }];
  const empty = await edit(book([['Total', `${total}|30`]]), [{ cell: 'A4', rows: [[null, null], [null, null]] }]);
  const again = await edit(empty.bytes, before);
  check('7: … emptied and written again, the row is in the table and the total is not', refsOf(again.bytes) === 'A1:B4' && cellsOf(again.bytes).B5.formula === 'SUM(Sales1[Amount])', refsOf(again.bytes));
  // A column that is worked out goes on in the new row, also one that reads the column as a whole
  const WIDE = [['Nr', 'Amount', 'Share', 'Sum'], [1, 10, '=Sales1[[#This Row],[Amount]]/SUM(Sales1[Amount])|0.5', '=SUM(B$2:B2)|10'], [2, 10, '=Sales1[[#This Row],[Amount]]/SUM(Sales1[Amount])|0.5', '=SUM(B$2:B3)|20']];
  const wide = (row) => tried(book([], { head: WIDE, ref: 'A1:D3' }), [{ cell: 'A4', rows: [row] }]);
  let got = await wide([3, 20, '=Sales1[@Amount]/SUM(Sales1[Amount])', '=SUM(B$2:B4)']);
  check('7: a share of the total and a sum up to the row are part of it', got.error === undefined && refsOf(got.bytes) === 'A1:D4' && cellsOf(got.bytes).C4.formula === 'Sales1[[#This Row],[Amount]]/SUM(Sales1[Amount])', got.error ?? refsOf(got.bytes));
  got = await wide([3, 20, '=[@Amount]/40', '=D3+B4']);
  check('7: a cell of its own row without the name of the table, the sum of the row before', got.error === undefined && refsOf(got.bytes) === 'A1:D4', got.error ?? refsOf(got.bytes));
  got = await wide(['=MAX(Sales1[Nr])+1', 20]);
  check('7: a number counted on from its own column would count itself', got.error === undefined && refsOf(got.bytes) === 'A1:D3', got.error ?? refsOf(got.bytes));

  // Made at random: a table never takes in a row that held something, nor a cell that reads itself then
  const off = [];
  let [grew, stayed] = [0, 0];
  for (let seed = FIRST; seed < FIRST + MANY; seed++) {
    let state = seed * 7919 + 17;
    const upTo = (n) => (state = (state * 48271) % 2147483647) % n;
    const pick = (list) => list[upTo(list.length)];
    const value = (r) => pick([1 + upTo(50), 'text', null, total, `=SUM(B2:B${r - 1})`, `=B${r}*2`, `=D${r}`, `=B${r - 1}+1`, '=SUM(Sales1[Region])', '=COUNTA(Sales1)', '=Rate', `=IF(B${r}>1,D5,1)`]);
    const old = Array.from({ length: 5 }, (_, i) => (upTo(3) ? [null, null] : [value(4 + i), value(4 + i)]).concat([null, pick([null, null, `${total}`, '=D4+1', 7])]));
    const shown = (v) => (typeof v === 'string' && v[0] === '=' ? `${v}|0` : v);
    const cells = Array.from({ length: 1 + upTo(3) }, () => {
      const at = 4 + upTo(3);
      return { cell: `${pick(['A', 'A', 'B'])}${at}`, rows: Array.from({ length: 1 + upTo(3) }, (_, i) => [value(at + i), value(at + i)].slice(0, 1 + upTo(2))) };
    });
    const got = await tried(book(old.map((r) => r.map(shown)), { names: { Rate: pick(['Sales1[Amount]', 'Sales!$D$4', 'Other!$A$1']) } }), cells);
    if (got.error) {
      off.push([seed, got.error]);
      continue;
    }
    const last = Number(/^A1:B(\d+)$/.exec(refsOf(got.bytes))[1]);
    if (last > 3) grew++;
    else stayed++;
    for (let r = 4; r <= last; r++) if (old[r - 4]?.slice(0, 2).some((v) => v !== null)) off.push([seed, 'took in a row that held something', r, old, cells]);
    if (got.notes.some((n) => /grew/.test(n)) !== last > 3) off.push([seed, 'does not say that it grew', got.notes, last]);
    // What each cell reads now, with the table as large as it is
    const now = cellsOf(got.bytes);
    const rate = /<definedName name="Rate">([^<]*)</.exec(dist('office/zip.js').Zip.read(got.bytes).text('xl/workbook.xml'))[1];
    const column = (c, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${c}${from + i}`);
    const reads = (f) => [
      ...(/Sales1\[Amount\]/.test(f) ? column('B', 2, last) : []),
      ...(/Sales1\[Region\]/.test(f) ? column('A', 2, last) : []),
      ...(/COUNTA\(Sales1\)/.test(f) ? [...column('A', 2, last), ...column('B', 2, last)] : []),
      ...(/\bRate\b/.test(f) ? (rate.includes('Sales1') ? column('B', 2, last) : rate.includes('$D$4') ? ['D4'] : []) : []),
      ...[...f.replace(/Sales1\[\w+\]/g, '').matchAll(/\b([A-D])(\d+)(?::[A-D](\d+))?/g)].flatMap((m) => column(m[1], Number(m[2]), Number(m[3] ?? m[2]))),
    ];
    // (a circle that was in the workbook or the change without the table is not the table's)
    const circle = (big) => {
      const from = (at, seen) => (now[at]?.formula ? reads(big ? now[at].formula : now[at].formula.replace(/Sales1\[(\w)\w+\]/g, (_, x) => (x === 'A' ? 'B2:B3' : 'A2:A3')).replace('COUNTA(Sales1)', 'A2:B3').replace(/\bRate\b/, rate.includes('Sales1') ? 'B2:B3' : 'Rate')) : []).some((x) => x === seen[0] || (!seen.includes(x) && from(x, [...seen, x])));
      return Object.keys(now).some((at) => /^[AB]/.test(at) && Number(at.slice(1)) > 3 && Number(at.slice(1)) <= last && from(at, [at]));
    };
    if (circle(true) && !circle(false)) off.push([seed, 'took in a cell that reads itself', last, old, cells]);
  }
  check(`7: ${MANY} changes under a table made at random (${grew} grew, ${stayed} stayed)`, !off.length && grew > MANY / 10 && stayed > MANY / 10, off.slice(0, 4));
}

async function speed() {
  // The total by way of more cells than are followed: whether the row would count itself is not known, so it stays out
  const FAR = 210_000;
  const chain = [`<row r="1">${text('A1', 'Region')}${text('B1', 'Amount')}${cell('D1', '<f>D2</f><v>10</v>')}</row>`, `<row r="2">${text('A2', 'North')}${cell('B2', '<v>10</v>')}${cell('D2', '<f>D3</f><v>10</v>')}</row>`];
  for (let r = 3; r <= FAR; r++) chain.push(`<row r="${r}">${cell(`D${r}`, r < FAR ? `<f>D${r + 1}</f><v>10</v>` : '<f>SUM(Far[Amount])</f><v>10</v>')}</row>`);
  const far = xlsx({ S: { data: chain.join(''), rels: [1] } }, { tables: { 1: tableXml(1, 'Far', 'A1:B2', ['Region', 'Amount']) } });
  const [stays, goes] = [await tried(far, [{ cell: 'A3', rows: [['Total', '=D1']] }]), await tried(far, [{ cell: 'A3', rows: [['South', 20]] }])];
  check('6: a cell that reads more than can be followed does not make a table grow, a plain row does', stays.notes?.length === 0 && /grew to A1:B3/.test(goes.notes?.[0]), [stays.error ?? stays.notes, goes.error ?? goes.notes]);

  // A long table that grows by many rows, with a sum up to the row and a share of all in each
  const HIGH = 40_000;
  let long = `<row r="1">${['Qty', 'Price', 'Sum', 'Part'].map((h, i) => text(`${letter(i + 1)}1`, h)).join('')}</row>`;
  for (let r = 2; r <= HIGH; r++) long += `<row r="${r}">${cell(`A${r}`, '<v>1</v>')}${cell(`B${r}`, `<f>A${r}*2</f><v>2</v>`)}${cell(`C${r}`, `<f>N(C${r - 1})+B${r}</f><v>1</v>`)}${cell(`D${r}`, `<f>Long[[#This Row],[Price]]/SUM(Long[Price])</f><v>1</v>`)}</row>`;
  const t0 = Date.now();
  const grown = await tried(xlsx({ S: { data: long, rels: [1] } }, { tables: { 1: tableXml(1, 'Long', `A1:D${HIGH}`, ['Qty', 'Price', 'Sum', 'Part']) } }), [{ cell: `A${HIGH + 1}`, rows: Array.from({ length: 5000 }, (_, i) => [1, `=A${HIGH + 1 + i}*2`, `=N(C${HIGH + i})+B${HIGH + 1 + i}`, '=[@Price]/SUM(Long[Price])']) }]);
  check(`6: a table of ${HIGH.toLocaleString('en-US')} rows grows by 5,000 with three formulas each: ${Date.now() - t0} ms`, grown.notes?.length === 1 && grown.notes[0].includes(`A1:D${HIGH + 5000}`) && Date.now() - t0 < 15_000, grown.error ?? grown.notes);
  const [ROWS, MOST] = [100_000, 10_000];
  let data = '';
  for (let r = 1; r <= ROWS; r++) data += `<row r="${r}">${[1, 2, 3, 4].map((c) => `<c r="${letter(c)}${r}"><v>${r * c}</v></c>`).join('')}<c r="E${r}"><f>A${r}+SUM(B${Math.max(1, r - 30)}:B${r})</f><v>1</v></c></row>`;
  const book = xlsx({ S: data });
  const each = Array.from({ length: MOST }, (_, i) => ({ cell: `B${i * 10 + 1}`, value: i }));
  for (const [what, cells] of [['one by one', each], ['as rows', [{ cell: 'G1', rows: Array.from({ length: MOST / 2 }, (_, i) => [i, 'x']) }]], ['under the last row', [{ cell: `A${ROWS + 1}`, rows: Array.from({ length: MOST / 2 }, (_, i) => [i, `=A${ROWS + 1 + i}*2`]) }]]]) {
    const t = Date.now();
    const got = await edit(book, cells);
    const took = Date.now() - t;
    check(`6: ${MOST.toLocaleString('en-US')} cells of a sheet with ${ROWS.toLocaleString('en-US')} rows, ${what}: ${took} ms`, took < 15_000 && got.bytes.length > 1000, took);
  }
}

(async () => {
  await formulas();
  await values();
  await random();
  await results2();
  await many();
  await tables();
  await speed();
  done();
})();
