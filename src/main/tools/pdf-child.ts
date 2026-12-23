// The process that reads one PDF for read_file (pdf.ts starts it): the file's bytes come on standard input, the text of
// its pages goes out as one line of JSON. A PDF is a stranger's data in a complicated format, so it is parsed here, away
// from the app: with a memory limit, a time limit, none of the app's environment and no word of where the file is.
//
// Arguments: first page, last page (0: to the end), how many characters of text to stop after.

/** Before the answer, so that nothing a library prints is taken for it */
export const PDF_ANSWER = '\u0001pdf:';

export interface PdfAnswer {
  /** Pages in the file */
  total: number;
  /** The text of the pages read, from the first asked for on; '' for a page without text */
  pages: string[];
  error?: 'password' | 'broken';
}

async function main(): Promise<void> {
  const [first, last, room] = process.argv.slice(2).map(Number);
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  let answer: PdfAnswer = { total: 0, pages: [] };
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)), { verbosity: 0 });
    answer.total = pdf.numPages;
    const end = last ? Math.min(last, pdf.numPages) : pdf.numPages;
    let used = 0;
    for (let n = first; n <= end; n++) {
      const { text } = await extractText(pdf, { pages: [n], mergePages: false });
      used += text[0].length;
      if (answer.pages.length && used > room) break;
      answer.pages.push(text[0]);
    }
  } catch (err) {
    answer = { ...answer, error: (err as Error)?.name === 'PasswordException' ? 'password' : 'broken' };
  }
  process.stdout.write(`${PDF_ANSWER}${JSON.stringify(answer)}\n`, () => process.exit(0));
}

if (require.main === module) void main();
