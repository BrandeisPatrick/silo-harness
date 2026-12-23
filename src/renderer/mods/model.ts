import type { LookKind, ModInfo, ModLayout, ModLookTarget, ModManifest, ModPermission, ModSeat } from '../../shared/mods';

// ---------- Mods ----------

/** docs/mods.md, "Permissions": what each permission lets a mod do, in plain words. */
export const PERMISSION_WORDS: Record<ModPermission, string> = {
  'session:read': 'Read the session on screen, tool calls included',
  'session:send': 'Send messages as you',
  'session:control': 'Stop, start, open and merge sessions',
  'sessions:read': 'Search all your sessions',
  model: 'Call the model, which uses tokens',
  'skills:read': 'List your skills',
  'config:read': 'Read non-secret settings',
  'config:write': 'Change some settings, like the theme',
  schedules: 'Manage scheduled tasks',
  remote: 'Turn remote control on or off',
  network: 'Reach the internet',
  hooks: "Watch and block the agent's actions",
  tools: 'Give the agent tools, and see what it hands them',
};

export function permissionWords(p: string): string {
  return (PERMISSION_WORDS as Record<string, string>)[p] ?? p;
}

export const SEAT_WORDS: Record<ModSeat, string> = {
  rail: 'a panel in the right-hand rail',
  tab: 'a tab in the side pane',
  composer: 'a strip above the composer',
  background: 'a background behind the window',
  worker: 'a hidden page that handles its hooks and tools',
};

export const LOOK_WORDS: Record<ModLookTarget, string> = {
  conversation: 'a look for the conversation',
  composer: 'a look for the chat bar',
};

// ---------- Kinds of mod, and the look tabs of Settings → Appearance ----------

/**
 * What a mod is, from what its manifest contributes. general: views in the rail, the side pane or above the composer,
 * or slash commands. background: a view in the background seat. composer / conversation: a look for that region.
 * A mod can be several kinds; one that contributes nothing is general.
 */
export type ModKind = 'general' | 'background' | 'composer' | 'conversation';

export type ModTab = 'mods' | 'backgrounds' | 'chat-bar' | 'conversation';

export interface ModTabInfo {
  id: ModTab;
  title: string;
  kind: ModKind;
  /** For "New …": what the form's Adds select starts at */
  newKind: NewModKind;
}

/** What the New mod form makes: a view in a seat or a look for a region. */
export type NewModKind = ModSeat | `look:${ModLookTarget}`;

export const MOD_TABS: ModTabInfo[] = [
  { id: 'mods', title: 'Mods', kind: 'general', newKind: 'rail' },
  { id: 'backgrounds', title: 'Background', kind: 'background', newKind: 'background' },
  { id: 'chat-bar', title: 'Chat bar', kind: 'composer', newKind: 'look:composer' },
  { id: 'conversation', title: 'Conversation', kind: 'conversation', newKind: 'look:conversation' },
];

export function isModTab(s: unknown): s is ModTab {
  return typeof s === 'string' && MOD_TABS.some((t) => t.id === s);
}

/** The tab of a kind; Mods for anything else (a kind an older list may still hold) */
export function tabOfKind(kind: ModKind): ModTab {
  return MOD_TABS.find((t) => t.kind === kind)?.id ?? 'mods';
}

/** The kinds a manifest contributes, in the order of the tabs. */
export function modKinds(manifest: ModInfo['manifest'] | null | undefined): ModKind[] {
  const c = manifest?.contributes ?? {};
  const views = c.views ?? [];
  const looks = c.looks ?? [];
  const has: Record<ModKind, boolean> = {
    general: views.some((v) => v.seat !== 'background') || (c.commands ?? []).length > 0,
    background: views.some((v) => v.seat === 'background'),
    composer: looks.some((l) => l.target === 'composer'),
    conversation: looks.some((l) => l.target === 'conversation'),
  };
  const out = MOD_TABS.map((t) => t.kind).filter((k) => has[k]);
  return out.length ? out : ['general'];
}

/** The tabs a mod appears in. */
export function modTabs(m: Pick<ModInfo, 'manifest'>): ModTab[] {
  return modKinds(m.manifest).map(tabOfKind);
}

/** The mods a tab lists, in list order. */
export function modsForTab<T extends Pick<ModInfo, 'manifest'>>(mods: readonly T[], tab: ModTab): T[] {
  return mods.filter((m) => modTabs(m).includes(tab));
}

/** A mod that is only looks (backgrounds, looks): it has no switch, its tabs decide what is in use. */
export function isLookOnly(manifest: ModManifest | null | undefined): boolean {
  if (!manifest) return false;
  const kinds = modKinds(manifest);
  return !kinds.includes('general');
}

/** The refs of looks, per region, in "<mod key>/<id>" (a project mod's key holds "/", so the last one splits). */
export function refMod(ref: string): string {
  return ref.slice(0, Math.max(0, ref.lastIndexOf('/')));
}

// ---------- Looks: Settings → Appearance → Background, Chat bar, Conversation ----------

export interface LookTabInfo {
  tab: ModTab;
  kind: LookKind;
  title: string;
  /** "chat bar look": what one of them is called in a sentence */
  noun: string;
  /** What Ask the agent… puts in the composer */
  prompt: string;
  /** The row of the tab's head: #sp-row-<id> (kept from the pickers of 0.8.0, so links to them still land) */
  row: string;
}

export const LOOK_TABS: LookTabInfo[] = [
  { tab: 'backgrounds', kind: 'background', title: 'Background', noun: 'background', prompt: 'Make a background that ', row: 'background' },
  { tab: 'chat-bar', kind: 'composer', title: 'Chat bar', noun: 'chat bar look', prompt: 'Make a chat bar look that ', row: 'look-composer' },
  { tab: 'conversation', kind: 'conversation', title: 'Conversation', noun: 'conversation look', prompt: 'Make a conversation look that ', row: 'look-conversation' },
];

export function lookTabOf(tab: ModTab): LookTabInfo | null {
  return LOOK_TABS.find((t) => t.tab === tab) ?? null;
}

export const SOURCE_WORDS: Record<ModInfo['scope'], string> = { bundled: 'Built-in', user: 'Yours', plugin: 'From a plugin', project: 'This project' };

/** One version a look tab offers: Default, your picture (backgrounds), or a part of a mod. */
export interface LookVersion {
  /** What the layout holds while it is in use: null for Default, "image" for your picture, else "<mod key>/<id>" */
  ref: string | null;
  /** The mod it belongs to (null: Default, your picture) */
  mod: ModInfo | null;
  /** "Starfield" */
  title: string;
  /** "Hyperspace · Built-in" */
  source: string;
  description?: string;
  /** A picture of it: a path in the mod (from the manifest), shown on its card */
  preview?: string;
}

/** The ref of each kind the layout has in use: "image" for your picture behind the window. */
export function lookInUse(layout: Partial<ModLayout> | null | undefined, kind: LookKind): string | null {
  if (!layout) return null;
  if (kind === 'background') return layout.background ?? (layout.backgroundImage ? 'image' : null);
  return layout.looks?.[kind] ?? null;
}

/** Every version of a kind: Default first, your picture (when there is one), then each mod's, in list order (built-in, yours, the project's). */
export function lookVersions(mods: readonly ModInfo[], kind: LookKind, picture?: string | null): LookVersion[] {
  const out: LookVersion[] = [{ ref: null, mod: null, title: 'Default', source: 'Silo Harness' }];
  if (kind === 'background' && picture) out.push({ ref: 'image', mod: null, title: 'Your picture', source: picture.split(/[\\/]/).pop()!.replace(/^\d+-/, '') });
  for (const m of mods) {
    const c = m.manifest?.contributes;
    if (!c || m.state === 'invalid') continue;
    const name = m.manifest!.name;
    const source = `${name} · ${SOURCE_WORDS[m.scope]}`;
    if (kind === 'background') {
      for (const v of c.views ?? []) if (v.seat === 'background') out.push({ ref: `${m.key}/${v.id}`, mod: m, title: v.title, source, ...(v.preview ? { preview: v.preview } : {}) });
      continue;
    }
    for (const l of c.looks ?? []) if (l.target === kind) out.push({ ref: `${m.key}/${l.id}`, mod: m, title: l.title, source, ...(l.description ? { description: l.description } : {}), ...(l.preview ? { preview: l.preview } : {}) });
  }
  return out;
}

/** Whether a look's first Use asks first: a mod of yours or a project's not approved yet (or asking for more since). */
export function needsApproval(m: Pick<ModInfo, 'scope' | 'approved' | 'state'>): boolean {
  return m.scope !== 'bundled' && !(m.approved ?? m.state === 'on');
}

/** The current choice of a kind in words, for Settings → Appearance. */
export function choiceWords(mods: readonly ModInfo[], layout: Partial<ModLayout> | null, kind: Exclude<ModKind, 'general'>): string {
  const ref = lookInUse(layout, kind);
  if (!ref) return 'Default';
  if (ref === 'image') return 'Your picture';
  const v = lookVersions(mods, kind).find((x) => x.ref === ref);
  if (!v) return `${ref} (not installed)`;
  return `${v.mod!.manifest!.name}: ${v.title}`;
}

/** A mod's matching parts: its first look of each kind. */
export interface LookSet {
  key: string;
  name: string;
  background: string | null;
  composer: string | null;
  conversation: string | null;
}

export function setOf(m: ModInfo): LookSet {
  const c = m.manifest?.contributes ?? {};
  const look = (t: ModLookTarget) => {
    const l = (c.looks ?? []).find((x) => x.target === t);
    return l ? `${m.key}/${l.id}` : null;
  };
  const bg = (c.views ?? []).find((v) => v.seat === 'background');
  return { key: m.key, name: m.manifest?.name ?? m.id, background: bg ? `${m.key}/${bg.id}` : null, composer: look('composer'), conversation: look('conversation') };
}

const LOOK_KINDS: LookKind[] = ['background', 'composer', 'conversation'];
const parts = (s: LookSet) => LOOK_KINDS.filter((k) => s[k]).length;

/** The sets ("Use the whole set"): every installed mod with at least `min` (default two) kinds of look. */
export function lookSets(mods: readonly ModInfo[], min = 2): LookSet[] {
  return mods.filter((m) => m.manifest && m.state !== 'invalid').map(setOf).filter((s) => parts(s) >= min);
}

/** Whether every part of a set is in use. */
export function setInUse(set: LookSet, layout: Partial<ModLayout> | null | undefined): boolean {
  return LOOK_KINDS.every((k) => !set[k] || lookInUse(layout, k) === set[k]);
}

/** The mods.use patch that puts a set's parts in use (or, with `use` false, takes them back to Default); kinds it lacks are left as they are. */
export function lookSetPatch(set: LookSet | null, use = true): Partial<Record<LookKind, string | null>> {
  const patch: Partial<Record<LookKind, string | null>> = {};
  if (!set) return patch;
  for (const k of LOOK_KINDS) if (set[k]) patch[k] = use ? set[k] : null;
  return patch;
}

export type ChipTone = 'neutral' | 'warn' | 'danger' | 'ok';

/** The chip after a mod's name when it is not simply on. A warning alone (a look for a region this app lacks) is no problem. */
export function modChip(m: Pick<ModInfo, 'state' | 'problems'>): { label: string; tone: ChipTone } | null {
  if (m.state === 'invalid') return { label: 'Problem', tone: 'danger' };
  if (m.state === 'paused') return { label: 'Paused: wants more access', tone: 'warn' };
  if (m.state === 'off') return { label: 'Off', tone: 'neutral' };
  if (m.problems.some((p) => !p.warning)) return { label: 'Problem', tone: 'danger' };
  return null;
}

export const MOD_GROUPS: { scope: ModInfo['scope']; title: string }[] = [
  { scope: 'bundled', title: 'Built-in' },
  { scope: 'user', title: 'Yours' },
  { scope: 'plugin', title: 'From plugins' },
  { scope: 'project', title: 'This project' },
];

/**
 * What turning a mod's switch on (or resuming it) grants, as lines for the confirmation, and the warnings that go with
 * them. Its looks are not part of it: they ask at their first Use (useSheet).
 */
export function grantSheet(m: Pick<ModInfo, 'state' | 'manifest' | 'wants' | 'wantsStyles' | 'granted'>): { title: string; lines: string[]; warnings: string[] } {
  const resuming = m.state === 'paused';
  const asked = resuming ? m.wants : (m.manifest?.permissions ?? []);
  const lines = asked.map(permissionWords);
  const warnings: string[] = [];
  if (asked.includes('network')) warnings.push('What it reads can leave this Mac.');
  const name = m.manifest?.name ?? 'This mod';
  return { title: resuming ? `Give ${name} more access?` : `Turn on ${name}?`, lines, warnings };
}

/** The confirmation of the first Use of a look of yours or a project's: what its pages may do, and that it restyles the app. */
export function useSheet(m: Pick<ModInfo, 'state' | 'manifest' | 'wants' | 'approved'>, kind: LookKind): { title: string; lines: string[]; warnings: string[] } {
  const asked = m.wants.length ? m.wants : (m.manifest?.permissions ?? []);
  const lines = asked.map(permissionWords);
  const what = kind === 'background' ? 'It draws behind the whole window and can restyle approval cards.' : `It restyles the ${kind === 'composer' ? 'chat bar' : 'conversation, approval cards included'}.`;
  const warnings = [what, 'Use it only if you trust where it came from.'];
  if (asked.includes('network')) warnings.push('What it reads can leave this Mac.');
  const name = m.manifest?.name ?? 'This look';
  return { title: m.state === 'paused' ? `Give ${name} more access?` : `Use ${name}?`, lines, warnings };
}

export function validModId(id: string): boolean {
  return /^[a-z][a-z0-9-]{1,39}$/.test(id);
}

/** A built-in icon name a manifest may use, else null (an SVG file in the mod is shown as an image instead). */
export function modIconFile(icon: string | undefined): string | null {
  return icon && /\.svg$/i.test(icon) && !icon.includes('..') ? icon : null;
}
