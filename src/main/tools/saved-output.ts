// Output too long for the conversation, kept whole in a file the agent can read in parts: what a command printed
// (shell.ts) and an MCP server's result (mcp/results.ts), written after the hooks that may take something out of it
// (agent/tool-run.ts). One folder per session under <os tmp>/silo-harness (a space's own in a space: tempDir), readable by
// this user only; files older than a day go when the app starts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../platform';

const MAX_AGE_MS = 24 * 3600_000;

/** Where one kind of output is kept: 'command-output' or 'mcp-results' */
export function savedOutputDir(kind: string): string {
  return path.join(tempDir(), kind);
}

/** A path segment from a name: no separators, no leading dots. */
export function safeSegment(s: string): string {
  return s.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_').slice(0, 80) || '_';
}

/**
 * Writes `text` to a new file (mode 0600) in the session's folder under `dir` (0700) and returns its path. Throws when
 * it cannot, and when one of the folders is a link: a sandboxed command may write in the temp folder.
 */
export function saveOutput(text: string, o: { dir: string; sessionId?: string; name: string }): string {
  const dir = path.join(o.dir, safeSegment(o.sessionId || 'no-session'));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const d of [path.dirname(o.dir), o.dir, dir]) if (!fs.lstatSync(d).isDirectory()) throw new Error(`${d} is not a folder`);
  fs.chmodSync(o.dir, 0o700);
  fs.chmodSync(dir, 0o700);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${stamp}-${o.name}-${crypto.randomBytes(3).toString('hex')}.txt`);
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  return file;
}

/** Removes saved output older than `maxAgeMs`, and session folders left empty. */
export async function cleanSavedOutput(root: string, maxAgeMs = MAX_AGE_MS, now = Date.now()): Promise<void> {
  let dirs: fs.Dirent[];
  try {
    dirs = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = path.join(root, d.name);
    let files: string[] = [];
    try {
      files = await fs.promises.readdir(dir);
    } catch {
      continue;
    }
    let kept = 0;
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const st = await fs.promises.lstat(p);
        if (st.isFile() && now - st.mtimeMs > maxAgeMs) await fs.promises.unlink(p);
        else kept++;
      } catch {
        kept++;
      }
    }
    if (!kept) await fs.promises.rmdir(dir).catch(() => undefined);
  }
}

/** The same for a space's whole folder of them, which no system empties: pictures lie in their kind's folder, the rest one deeper */
export async function cleanSpaceOutput(root: string): Promise<void> {
  const kinds = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
  for (const kind of kinds) if (kind.isDirectory()) await cleanSavedOutput(path.join(root, kind.name));
  await cleanSavedOutput(root);
}
