// A page to print from Markdown (a PDF): no script, nothing that is fetched, its pictures in it.

import { type Block, blocksOf, plain, type Span } from './markdown';
import type { Given } from './package';
import { pictureType } from './parts';
import { titleOf } from './docx-write';
import { escapeXml } from './xml';
import { OfficeError } from './zip';

const CSS = `body{font:11pt/1.5 -apple-system,"Helvetica Neue",Helvetica,Arial,sans-serif;color:#111;margin:0}
h1,h2,h3,h4,h5,h6{line-height:1.25;margin:1.4em 0 .5em;break-after:avoid}h1{font-size:20pt}h2{font-size:15pt}h3{font-size:12.5pt}h4,h5,h6{font-size:11pt}
body>:first-child{margin-top:0}p{margin:0 0 .7em;orphans:2;widows:2;overflow-wrap:break-word}ul,ol{margin:0 0 .7em;padding-left:1.6em}li{margin:.15em 0}li>p{margin:0 0 .3em}li ul,li ol{margin:.1em 0 .2em}li.task{list-style:none;margin-left:-1.3em}
table{border-collapse:collapse;width:100%;margin:.4em 0 1em;font-size:10pt}thead{display:table-header-group}tr{break-inside:avoid}th,td{text-align:left;vertical-align:top;padding:.35em .6em;border-bottom:.5pt solid #bbb;overflow-wrap:break-word}th{border-bottom:1pt solid #444}
pre{background:#f5f5f5;padding:.7em .9em;font-size:9pt;line-height:1.45;white-space:pre-wrap;overflow-wrap:break-word}code{font-family:Menlo,Consolas,"Courier New",monospace;font-size:.9em}pre code{font-size:1em}
blockquote{margin:0 0 .7em;padding-left:.9em;border-left:1.5pt solid #bbb;color:#555}hr{border:0;border-top:.5pt solid #bbb;margin:1.2em 0}img{max-width:100%;max-height:220mm}a{color:#0563c1}
.page{break-before:page}.notes{margin-top:2em;padding-top:.6em;border-top:.5pt solid #bbb;font-size:9pt}`;

export function pageOf(markdown: string, images: Given[]): { html: string; title: string } {
  const blocks = blocksOf(markdown);
  const notes: string[] = [];
  const picture = (src: string, alt: string): string => {
    const given = images.find((g) => g.src === src);
    const mime = given && pictureType(given.bytes);
    if (!given || !mime) throw new OfficeError(`was not written: ${src} is not a PNG, JPEG, GIF or WebP picture`);
    return `<img src="data:${mime};base64,${given.bytes.toString('base64')}" alt="${escapeXml(alt)}">`;
  };
  const spans = (list: Span[]): string =>
    list
      .map((s) => {
        if (s.image) return picture(s.image.src, s.image.alt);
        if (s.note) return `<sup>${notes.push(spans(s.note))}</sup>`;
        let out = escapeXml(s.text).replace(/\n/g, '<br>');
        for (const [on, tag] of [[s.code, 'code'], [s.strike, 's'], [s.italic, 'em'], [s.bold, 'strong']] as const) if (on) out = `<${tag}>${out}</${tag}>`;
        return s.link ? `<a href="${escapeXml(s.link)}">${out}</a>` : out;
      })
      .join('');
  const all = (list: Block[]): string => {
    let page = '';
    return list
      .map((b) => {
        const at = page;
        page = '';
        if (b.is === 'page') {
          page = ' class="page"';
          return '';
        }
        if (b.is === 'heading') return `<h${b.level}${at}>${spans(b.text)}</h${b.level}>`;
        if (b.is === 'text') return `<p${at}>${spans(b.text)}</p>`;
        if (b.is === 'line') return `<hr${at}>`;
        if (b.is === 'code') return `<pre${at}><code>${escapeXml(b.text)}</code></pre>`;
        if (b.is === 'quote') return `<blockquote${at}>${all(b.blocks)}</blockquote>`;
        if (b.is === 'table') {
          const row = (r: Span[][], tag: string) => `<tr>${r.map((c, i) => `<${tag}${b.align[i] ? ` style="text-align:${b.align[i]}"` : ''}>${spans(c)}</${tag}>`).join('')}</tr>`;
          return `<table${at}><thead>${row(b.rows[0], 'th')}</thead><tbody>${b.rows.slice(1).map((r) => row(r, 'td')).join('')}</tbody></table>`;
        }
        const items = b.items.map((item) => {
          const head = item[0]?.is === 'text' ? item[0] : null;
          const task = head && /^\[([ xX])\] /.exec(plain(head.text));
          if (task) head.text[0] = { ...head.text[0], text: `${task[1] === ' ' ? '☐' : '☑'} ${head.text[0].text.slice(4)}` };
          // (one paragraph alone stands in its item without the room of one)
          return `<li${task ? ' class="task"' : ''}>${head ? spans(head.text) + all(item.slice(1)) : all(item)}</li>`;
        });
        return b.ordered ? `<ol${at}${b.start !== 1 ? ` start="${b.start}"` : ''}>${items.join('')}</ol>` : `<ul${at}>${items.join('')}</ul>`;
      })
      .join('\n');
  };
  const body = all(blocks);
  const title = titleOf(blocks);
  const end = notes.length ? `<ol class="notes">${notes.map((n) => `<li>${n}</li>`).join('')}</ol>` : '';
  return { title, html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${escapeXml(title)}</title><style>${CSS}</style></head><body>${body}${end}</body></html>` };
}
