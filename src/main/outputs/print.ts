// A page of the app's own making (office/html.ts) printed as a PDF, for write_document. It is loaded in a view nobody
// sees, in a session of its own with no script and no way out: that one address answers, with the page, and nothing else does.

import { session, WebContentsView } from 'electron';
import type { PrintService } from '../app';

const PAGE = 'https://print.invalid/';
const TIMEOUT = 60_000;
/** Inches */
const MARGINS = { top: 0.8, bottom: 0.8, left: 0.85, right: 0.85 };
const NUMBERS = '<div style="width:100%;text-align:center;font:9px -apple-system,Helvetica,Arial,sans-serif;color:#7f7f7f"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';

let count = 0;

export const pdf: PrintService['pdf'] = async (html, { letter }) => {
  // (no `persist:`: gone with the app)
  const own = session.fromPartition(`print-${++count}`);
  const answer = (req: Request) => (req.url === PAGE ? new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }) : new Response('', { status: 404 }));
  for (const scheme of ['https', 'http', 'file', 'ws', 'wss']) if (!own.protocol.isProtocolHandled(scheme)) own.protocol.handle(scheme, answer);
  const view = new WebContentsView({ webPreferences: { session: own, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const wc = view.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  let timer: NodeJS.Timeout | undefined;
  try {
    const print = wc.loadURL(PAGE).then(() => wc.printToPDF({ pageSize: letter ? 'Letter' : 'A4', printBackground: true, margins: MARGINS, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: NUMBERS, generateTaggedPDF: true, generateDocumentOutline: true }));
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('It took too long to print.')), TIMEOUT);
    });
    return await Promise.race([print, late]);
  } finally {
    clearTimeout(timer);
    wc.close();
  }
};
