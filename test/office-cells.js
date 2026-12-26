// The cells of an Excel workbook (src/main/office: xlsx-edit, xlsx-write, formulas): which formulas are written and
// how they stand in the file, which texts are numbers, and how long a large sheet takes.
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
    check(`1: ${JSON.stringify(f)} is written`, got.formula === (wanted ?? f.slice(1)) && same(got.notes, []) && got.unworked === 2, got);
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
  check('3: in the look of money, or beside the word "day", it gets one of its own', ['E2', 'F2', 'H2'].every((c) => /^(14|22)$/.test(formatOf(c))) && r.cells.D2.value === 46085, ['E2', 'F2', 'H2'].map(formatOf));

  const made = await work({ do: 'xlsx', title: 'x', author: 'a', date: '2026-01-01T00:00:00Z', sheets: [{ name: 'A', rows: [['Year', '2025', '2026'], ['North', '10', 20], ['South', '30.5', '']], columns: [null, null, { format: '0.0' }] }, { name: 'B', rows: [['Nr', 'Sum'], ['0012', '=A!B2'], ['13', '=SUM(A!B2:B3)']] }] }, []);
  const [a, b] = [cellsOf(made.bytes, 1), cellsOf(made.bytes, 2)];
  check('2: a new workbook: numbers under a head of texts', same([a.B1.value, a.B2.value, a.C2.value, a.B3.value], ['2025', 10, 20, 30.5]) && b.A3.value === '13' && b.A3.type === 's', { a, b });
}

async function speed() {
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
  await speed();
  done();
})();
