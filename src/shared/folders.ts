// The other folders a session works in (app/folders.ts): what the window asks. Types only.

/** The folders now; null when the user closed the folder dialog */
export type FoldersResult = { ok: true; folders: string[] } | { ok: false; error: string } | null;

export interface FoldersRpc {
  /** Adds a folder to the session on screen; with none given, the folder dialog asks for it */
  'folders.add': (dir?: string) => FoldersResult;
  'folders.remove': (dir: string) => FoldersResult;
}
