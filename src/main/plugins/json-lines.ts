// Which line of a JSON file a field is on, for a check that says where to look (check.ts). JSON.parse gives neither
// that nor, for most mistakes, the line of the mistake; and it takes a key that is there twice without a word.

interface Node {
  line: number;
  keys?: Map<string, Node>;
  items?: Node[];
}

export interface JsonLines {
  /** What makes it no JSON, and where */
  error?: { line: number; text: string };
  /** Keys that are there a second time: only the last one counts */
  twice: { key: string; line: number }[];
  /** The line of "network.proxy" or "permissions.allow[1]"; of the nearest one above it that is there */
  lineOf(path: string): number;
}

class Broken extends Error {}

export function jsonLines(text: string): JsonLines {
  let at = 0;
  let line = 1;
  const twice: JsonLines['twice'] = [];
  const space = () => {
    for (; at < text.length && ' \t\r\n\ufeff'.includes(text[at]); at++) if (text[at] === '\n') line++;
  };
  const wants = (what: string): never => {
    throw new Broken(at >= text.length ? `it ends where ${what} should be` : text[at] === '/' ? 'JSON has no comments' : `${JSON.stringify(text.slice(at).split(/[\s,:{}[\]]/)[0] || text[at])} where ${what} should be`);
  };
  const string = (): string => {
    const m = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
    m.lastIndex = at;
    const got = m.exec(text)?.[0];
    if (!got) throw new Broken('a text that does not end on its line, or has a "\\" JSON does not know');
    at += got.length;
    return JSON.parse(got) as string;
  };
  const value = (path: string): Node => {
    space();
    const node: Node = { line };
    const c = text[at];
    if (c === '{') {
      node.keys = new Map();
      at++;
      for (space(); text[at] !== '}'; ) {
        if (node.keys.size) {
          if (text[at] !== ',') wants('a "," or a "}"');
          at++;
          space();
          if (text[at] === '}') throw new Broken('a "," with nothing after it');
        }
        if (text[at] !== '"') wants('a key in quotes');
        const on = line;
        const key = string();
        space();
        if (text[at] !== ':') wants('a ":"');
        at++;
        const child = value(path ? `${path}.${key}` : key);
        if (node.keys.has(key)) twice.push({ key: path ? `${path}.${key}` : key, line: on });
        node.keys.set(key, { ...child, line: on });
        space();
      }
      at++;
    } else if (c === '[') {
      node.items = [];
      at++;
      for (space(); text[at] !== ']'; ) {
        if (node.items.length) {
          if (text[at] !== ',') wants('a "," or a "]"');
          at++;
          space();
          if (text[at] === ']') throw new Broken('a "," with nothing after it');
        }
        node.items.push(value(`${path}[${node.items.length}]`));
        space();
      }
      at++;
    } else if (c === '"') string();
    else {
      const m = /(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\w.])/y;
      m.lastIndex = at;
      const got = m.exec(text)?.[0];
      if (got) at += got.length;
      else wants('a value');
    }
    return node;
  };
  let root: Node = { line: 1 };
  let error: JsonLines['error'];
  try {
    root = value('');
    space();
    if (at < text.length) wants('the end of the file');
  } catch (err) {
    if (!(err instanceof Broken)) throw err;
    error = { line, text: err.message };
  }
  const lineOf = (path: string): number => {
    let node = root;
    for (let rest = path; rest; ) {
      const nth = /^\[(\d+)\]\.?/.exec(rest);
      // (a key may have a dot in it: the longest that fits is meant)
      const key = nth ? undefined : [...(node.keys?.keys() ?? [])].filter((k) => rest === k || (rest.startsWith(k) && '.['.includes(rest[k.length]))).sort((a, b) => b.length - a.length)[0];
      const next = nth ? node.items?.[Number(nth[1])] : key === undefined ? undefined : node.keys!.get(key);
      if (!next) break;
      node = next;
      rest = nth ? rest.slice(nth[0].length) : rest.slice(key!.length).replace(/^\./, '');
    }
    return node.line;
  };
  return { ...(error ? { error } : {}), twice, lineOf };
}
