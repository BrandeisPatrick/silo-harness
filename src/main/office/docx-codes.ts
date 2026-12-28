// The fields of a Word document that Word works out itself, as a date, a sum or the number of a page: what they show is
// written anew when Word updates them, so a change of it does not last. (Those of a form are in docx-fields.ts.)

import { attr, type El, els, textIn } from './xml';

export interface Worked {
  /** What it is, by the code it has: DATE, =SUM(ABOVE) */
  name: string;
  /** What the end of it is in: a run, or the field itself */
  end?: El;
}
interface Open {
  code: string;
  /** Behind the code, where the result is */
  result: boolean;
  worked: Worked | null;
}

/** These show what somebody wrote or chose, and keep it */
const KEPT = /^(HYPERLINK|MACROBUTTON|GOTOBUTTON|FORMTEXT|FORMCHECKBOX|FORMDROPDOWN|PRIVATE)$/i;
const ON = (v: string | undefined): boolean => v !== undefined && !/^(0|false|off)$/.test(v);

function nameOf(code: string): string {
  const plain = code.trim();
  return (plain.startsWith('=') ? plain.split('\\')[0].trim() : (plain.split(/\s/)[0] ?? '')).slice(0, 40);
}

/** The field that each piece of a run is in, where it is in one: the outermost, which writes those in it anew too */
export function workedIn(roots: El[]): Map<El, Worked> {
  const out = new Map<El, Worked>();
  const walk = (el: El, open: Open[], simple: Worked | null) => {
    for (const k of els(el)) {
      // (what somebody deleted is no field any more; what is written in a box does not come from the field around it)
      if (/^(w:(del|moveFrom|pPr|rPr)|mc:Fallback)$/.test(k.tag)) continue;
      if (k.tag === 'w:txbxContent') {
        walk(k, [], null);
        continue;
      }
      if (k.tag === 'w:fldSimple') {
        const name = nameOf(attr(k, 'instr') ?? '');
        walk(k, open, simple ?? (KEPT.test(name) || ON(attr(k, 'fldLock')) ? null : { name, end: k }));
        continue;
      }
      if (k.tag !== 'w:r') {
        walk(k, open, simple);
        continue;
      }
      for (const piece of els(k)) {
        const last = open[open.length - 1];
        const type = piece.tag === 'w:fldChar' ? attr(piece, 'fldCharType') : undefined;
        if (type === 'begin') open.push({ code: '', result: false, worked: ON(attr(piece, 'fldLock')) ? null : { name: '' } });
        else if (type === 'separate' && last) last.result = true;
        else if (type === 'end' && last) {
          if (last.worked) last.worked.end = k;
          open.pop();
        } else if (piece.tag === 'w:instrText' && last && !last.result) {
          last.code += textIn(piece);
          if (last.worked) last.worked.name = nameOf(last.code);
        } else if (piece.tag !== 'w:rPr') {
          const by = simple ?? open.find((f) => f.worked && !KEPT.test(f.worked.name))?.worked;
          if (by) out.set(piece, by);
        }
        walk({ ...k, kids: [piece] }, open, simple);
      }
    }
  };
  for (const root of roots) walk(root, [], null);
  return out;
}

/** What to say of the fields that were changed; '' for none */
export function workedNote(names: string[]): string {
  const some = [...new Set(names)];
  if (!some.length) return '';
  const own = some.every((n) => /^ADDIN$/i.test(n)) ? 'an add-in of Word fills' : 'Word works out itself';
  const which = some.filter(Boolean).length ? ` (${some.filter(Boolean).join(', ')})` : '';
  const text = 'To keep it, change what the field reads, or ask the user to make it text first: click it in Word and press ⌘⇧F9 (Ctrl+Shift+F9 on Windows).';
  return some.length === 1 ? `The change is in a field that ${own}${which}, and is gone when it does so next. ${text}` : `Changes are in fields that ${own}${which}, and are gone when it does so next. ${text.replace('keep it', 'keep one').replace('the field', 'its field')}`;
}
