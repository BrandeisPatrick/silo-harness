// Text of a stranger's, as it is shown: characters that would hide or reorder what is there are written out, since the
// user agrees to what they can read. In a terminal it also keeps control sequences from being obeyed.

// A string, so the compiler cannot turn the escapes into the characters themselves
const HIDDEN = new RegExp('[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]|[\\u{e0000}-\\u{e007f}]', 'gu');

export const plain = (s: string): string => s.replace(HIDDEN, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);
