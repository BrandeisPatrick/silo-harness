// What the command palette finds: the window's actions, the sessions, the pages of Settings, the panes that mods add, the
// skills and commands of the "/" menu, and the spaces. Each comes from the list its own menu is drawn from.

import type { SessionMeta } from '../../shared/types';
import { basename, byId } from '../dom.js';
import { rpc } from '../rpc.js';
import type { SlashMenu } from '../composer/index.js';
import type { SideMeta, SidebarView } from '../sessions/index.js';
import type { NewTabTool } from '../side-pane/index.js';
import { SECTIONS } from '../settings/index.js';
import { type ActionId, ACTIONS } from '../widgets/index.js';
import { createDialog, type PaletteDeps } from './dialog.js';
import type { PaletteEntry, PaletteGroup } from './model.js';

export interface WindowPaletteDeps extends Pick<PaletteDeps, 'dialogOpen' | 'hideBrowser' | 'afterClose'> {
  /** What each action does, and whether it can now (always, unless it says) */
  deeds: Record<ActionId, { run(): void; can?(): boolean }>;
  sessions(): SessionMeta[];
  /** The session on screen; '' while a page is */
  currentId(): string;
  openSession(id: string): void;
  /** What waits for the user, and what ended in an error out of sight (the sidebar's) */
  wanting: SidebarView['wanting'];
  /** One of those: a session, or a run of a flow */
  openRow(id: string): void;
  openSettings(section?: string): void;
  /** The tools of the side pane, those of mods among them */
  tools(): NewTabTool[];
  openTool(tab: string): void;
  slashItems: SlashMenu['slashItems'];
  /** Puts a /command in the chat bar */
  putCommand(name: string): void;
}

export function createPalette(d: WindowPaletteDeps): { toggle(): void } {
  const actions = (): PaletteGroup => ({
    label: 'Actions',
    entries: ACTIONS.flatMap(({ id, label, keys, icon, also }) => (id && id !== 'palette' && d.deeds[id].can?.() !== false ? [{ label, keys, icon, also, run: d.deeds[id].run }] : [])),
  });

  /** Those that wait for the user first, then those that ended in an error, as the sidebar has them; the rest last used first, those another session started after all others */
  function sessions(): PaletteGroup {
    const { waiting, failed } = d.wanting();
    const marked = (m: SideMeta, mark: 'waiting' | 'failed'): PaletteEntry => {
      const where = (m.cwd && basename(m.cwd)) || '';
      const [says, also] = mark === 'waiting' ? ['Waits for you', 'waiting approval question'] : ['Failed', 'error stopped'];
      return { label: m.title, note: [says, where].filter(Boolean).join(' · '), also, mark, run: () => d.openRow(m.id) };
    };
    const first = [...waiting.filter((m) => m.id !== d.currentId()).map((m) => marked(m, 'waiting')), ...failed.map((m) => marked(m, 'failed'))];
    const shown = new Set([...waiting, ...failed].map((m) => m.id));
    const own = (s: SessionMeta): number => Number(!s.parentId && !s.dream && !s.flow);
    const others = d.sessions().filter((s) => s.id !== d.currentId() && !shown.has(s.id));
    others.sort((a, b) => own(b) - own(a) || b.updatedAt - a.updatedAt);
    return { label: 'Sessions', atFirst: Math.max(5, first.length), entries: [...first, ...others.map((s): PaletteEntry => ({ label: s.title, note: s.cwd && basename(s.cwd), icon: 'message', run: () => d.openSession(s.id) }))] };
  }

  const settings = (): PaletteGroup => ({
    label: 'Settings',
    atFirst: 0,
    entries: SECTIONS.filter((s) => !s.searchOnly).map((s) => ({ label: s.title, note: 'Settings', icon: s.icon, run: () => d.openSettings(s.id) })),
  });

  const panes = (): PaletteGroup => ({
    label: 'Panes',
    atFirst: 0,
    entries: d.tools().filter((t) => t.tab.startsWith('mod:')).map((t) => ({ label: t.title, note: 'Mod', icon: 'puzzle', run: () => d.openTool(t.tab) })),
  });

  async function commands(): Promise<PaletteGroup> {
    const all = await d.slashItems();
    // (a plugin's /format-tools:review is found as /review too)
    return {
      label: 'Skills and commands',
      atFirst: 0,
      entries: [...all.skills, ...all.commands.filter((c) => !c.twin)].map((c) => ({ label: `/${c.name}`, also: `/${c.name.slice(c.name.lastIndexOf(':') + 1)}`, note: c.argumentHint && c.tag ? `${c.argumentHint} · ${c.description}` : c.description, icon: c.tag === 'mod' ? 'puzzle' : 'sparkles', run: () => d.putCommand(c.name) })),
    };
  }

  /** As File → Open space has them; none while there are no spaces */
  async function spaces(): Promise<PaletteGroup> {
    const { here, all } = await rpc('spaces.list');
    const names = all.length ? [...all.map((s) => s.name), null] : [];
    return {
      label: 'Spaces',
      atFirst: 0,
      entries: names.filter((name) => name !== (here?.name ?? null)).map((name) => ({ label: name === null ? 'Open the window without a space' : `Open space ${name}`, icon: 'external-link', run: () => void rpc('spaces.open', name) })),
    };
  }

  /** Types into the search field of another place, as a person would */
  function typeInto(id: string, text: string): void {
    const field = byId<HTMLInputElement>(id);
    field.value = text;
    field.dispatchEvent(new Event('input'));
  }

  return createDialog({
    dialogOpen: d.dialogOpen,
    hideBrowser: d.hideBrowser,
    afterClose: d.afterClose,
    groups: () => [sessions(), actions(), settings(), panes(), commands(), spaces()],
    further: (text) => [
      { label: `Search what was said for “${text}”`, icon: 'search', run: () => (d.deeds.search.run(), typeInto('session-search', text)) },
      { label: `Search Settings for “${text}”`, icon: 'settings', run: () => (d.openSettings(), typeInto('settings-search', text)) },
    ],
  });
}
