// The welcome screen's folder row (#folder-row, under the title): the working folder's path, with the home folder as
// "~" and a long path shortened in the middle (the whole path is the tooltip), and Choose folder, a menu of the Silo
// folder, the recent project folders (AppConfig.recentDirs) and "Choose another folder…", which opens the folder
// dialog. In a git repository, Worktree beside it: pressed, the first message starts the session in a copy of its own.
// The app decides which folders the menu lists and does the switch (see FolderRowOptions).

import { basename } from '../dom.js';
import { icon } from '../icons.js';
import { shortPath, tilde, worktreeOf } from '../home.js';
import { closeMenu, menuAnchoredTo, openMenu } from './popover.js';

/** The contract's limit: the main process keeps at most this many recent folders */
export const MAX_RECENT = 8;

/** "/Users/me/app/" → "/Users/me/app" (the root stays "/") */
export function cleanDir(dir: string): string {
  const d = String(dir ?? '').trim();
  return d.length > 1 ? d.replace(/\/+$/, '') || '/' : d;
}

/**
 * The menu's folders: the Silo folder, then the working folder when it is neither that nor a recent one, then the
 * recent folders. Absolute paths only, no repeats, at most MAX_RECENT recent ones.
 */
export function folderChoices(silo: string, recent: unknown, current: string): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v !== 'string') return;
    const d = cleanDir(v);
    if (d.startsWith('/') && !out.includes(d)) out.push(d);
  };
  const list = Array.isArray(recent) ? recent.slice(0, MAX_RECENT) : [];
  add(silo);
  if (!list.some((v) => typeof v === 'string' && cleanDir(v) === cleanDir(current))) add(current);
  for (const v of list) add(v);
  return out;
}

export interface FolderRowOptions {
  /** #folder-row */
  root: HTMLElement;
  /** The folders the menu lists, in order */
  choices(): string[];
  /** A folder in the menu was picked: switch to it. The button shows it is busy (and takes no click) until this settles. */
  onPick(dir: string, button: HTMLButtonElement): Promise<void> | void;
  /** "Choose another folder…": the folder dialog */
  onChoose(button: HTMLButtonElement): Promise<void> | void;
  /** "Also work in another folder…": the folder dialog, for a folder besides this one */
  onAdd(button: HTMLButtonElement): Promise<void> | void;
  /** "On another machine…": the dialog for a folder there, over SSH */
  onMachine(): void;
  /** Whether a session can start in a git worktree of the folder on screen */
  canWorktree(): Promise<boolean>;
}

export interface FolderRow {
  /** Shows this folder as the working folder (none hides the row), and the other ones the session works in */
  render(dir: string, more?: string[]): void;
  /** Worktree is pressed: the next first message starts in one */
  worktreeWanted(): boolean;
  /** Shows the worktree being made while `fn` runs; released once it was made */
  makingWorktree<T extends { ok: boolean }>(fn: () => Promise<T>): Promise<T>;
}

export function createFolderRow(o: FolderRowOptions): FolderRow {
  const root = o.root;
  root.innerHTML =
    `<span class="folder-row-icon" aria-hidden="true">${icon('folder', 14)}</span>` +
    `<span class="folder-row-path" id="folder-row-path"><bdi dir="ltr"></bdi></span>` +
    `<span class="folder-row-actions"><button type="button" class="btn sm folder-row-btn" id="folder-row-btn" aria-haspopup="menu" aria-expanded="false">` +
    `<span>Choose folder</span><span class="folder-row-chev" aria-hidden="true">${icon('chevron-down', 12)}</span></button>` +
    `<button type="button" class="btn sm folder-row-tree" id="folder-row-tree" aria-pressed="false" data-tip="Start in a copy of the last commit, on a new branch" hidden>${icon('git-branch', 12)}<span>Worktree</span></button></span>`;
  const pathEl = root.querySelector<HTMLElement>('.folder-row-path')!;
  const pathText = pathEl.querySelector('bdi')!;
  const button = root.querySelector<HTMLButtonElement>('.folder-row-btn')!;
  const tree = root.querySelector<HTMLButtonElement>('.folder-row-tree')!;
  const treeText = tree.querySelector('span')!;
  let current = '';
  let busy = false;

  const press = (on: boolean) => tree.setAttribute('aria-pressed', String(on));
  const wanted = () => !tree.hidden && tree.getAttribute('aria-pressed') === 'true';
  tree.addEventListener('click', () => {
    if (!busy) press(!wanted());
  });

  const run = async (fn: () => Promise<void> | void) => {
    if (busy) return;
    busy = true;
    button.classList.add('busy');
    button.setAttribute('aria-busy', 'true');
    try {
      await fn();
    } finally {
      busy = false;
      button.classList.remove('busy');
      button.removeAttribute('aria-busy');
    }
  };

  button.addEventListener('click', () => {
    if (busy) return;
    if (menuAnchoredTo(button)) return closeMenu();
    const here = cleanDir(current);
    button.setAttribute('aria-expanded', 'true');
    openMenu(
      [
        { items: o.choices().map((dir) => ({ label: shortPath(dir), icon: 'folder' as const, checked: dir === here, onSelect: () => void run(() => (dir === here ? undefined : o.onPick(dir, button))) })) },
        { items: [{ label: 'Choose another folder…', onSelect: () => void run(() => o.onChoose(button)) }, { label: 'Also work in another folder…', onSelect: () => void run(() => o.onAdd(button)) }, { label: 'On another machine…', onSelect: () => o.onMachine() }] },
      ],
      { anchor: button, placement: 'bottom-start', minWidth: 240, className: 'folder-menu', onClose: () => button.setAttribute('aria-expanded', 'false') },
    );
  });

  return {
    render(dir: string, more: string[] = []) {
      const changed = current !== String(dir ?? '');
      current = String(dir ?? '');
      // In a worktree already: the project it is a copy of (the top bar names the worktree)
      const label = current ? [shortPath(worktreeOf(current)?.project ?? current), ...more.map(basename)].join(' + ') : '';
      if (changed) {
        // Another folder, another decision
        press(false);
        tree.hidden = true;
        const asked = current;
        if (current) {
          void o.canWorktree().then(
            (ok) => {
              if (current === asked) tree.hidden = !ok;
            },
            () => undefined,
          );
        }
      }
      if (pathText.textContent !== label) pathText.textContent = label;
      pathEl.dataset.tip = [current, ...more].map(tilde).join(', ');
      root.hidden = !current;
    },
    worktreeWanted: wanted,
    async makingWorktree(fn) {
      let made: { ok: boolean } | undefined;
      treeText.textContent = 'Making the worktree…';
      await run(async () => {
        made = await fn();
      });
      treeText.textContent = 'Worktree';
      if (made?.ok) press(false);
      return made as Awaited<ReturnType<typeof fn>>;
    },
  };
}

/** A folder's name for messages ("app"; "/" for the root) */
export function dirName(dir: string): string {
  return basename(dir) || dir;
}
