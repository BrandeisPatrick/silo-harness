// Where a path really is.

import fs from 'node:fs';
import path from 'node:path';

/** Links that lead to links, before it is a circle */
const MAX_LINKS = 40;
/** No system opens a path of more than 4,096, nor starts from a folder whose own is longer */
const LONGEST = 8192;
/** The system's own: /dev/stdin leads to a pipe, by a name that is no file's */
const SYSTEM = /^\/(dev|proc)\//;

/**
 * The real path of `p`, with every link on the way followed. Of one that is not there yet, the place where a write to it
 * would make it: in the nearest folder that is there, or where a link points that leads to nothing yet. (Native: on a Mac
 * it also says how a name is written, and CUSTOMERS/a.csv is the file customers/a.csv.)
 */
export function realPlace(p: string): string {
  let cur = path.resolve(p);
  if (cur.length > LONGEST) return cur;
  const rest: string[] = [];
  let links = 0;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const to = links < MAX_LINKS && !SYSTEM.test(cur) ? leadsTo(cur) : null;
      if (to !== null) {
        links++;
        cur = to;
        continue;
      }
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

function leadsTo(link: string): string | null {
  try {
    const to = fs.readlinkSync(link);
    return path.resolve(fs.realpathSync.native(path.dirname(link)), to);
  } catch {
    return null;
  }
}
