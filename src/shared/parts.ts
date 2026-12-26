// The parts of the harness a person can change (docs/customize.md): what each is, what holds now, where that comes
// from and what opens on a click. Each module of the main process registers its own (app.parts.register), and the
// Customize page is drawn from the list, so a new kind of part appears there by itself. Types only.

/** Where what holds comes from: the app itself, your own files and choices, the project's files, a plugin or mod, the organisation */
export type PartSource = 'builtin' | 'user' | 'project' | 'plugin' | 'managed';

/** The headings of the page, in this order (parts/registry.ts) */
export type PartGroup = 'The agent' | 'What you can add' | 'The app';

/** The parts whose place in a project is its settings.json: the page has a form for each (renderer/pages/project-form.ts) */
export type ProjectFormId = 'model' | 'tools' | 'permissions' | 'limits' | 'window';

/** What a click opens: a section of Settings or a row of it, a page of the window, a tab beside the chat, a file, or a form under the row */
export type PartOpens = { form: ProjectFormId } | { settings: string } | { page: 'scheduled' | 'dreaming' | 'cases' } | { tab: 'flow' } | { file: string };

/** What holds now */
export interface PartNow {
  /** One line, for a person: "Ask before acting, 4 rules". Never a secret, nor where one is. */
  text: string;
  /** Every place it comes from; absent: the app itself; an empty list: there is nothing yet */
  from?: PartSource[];
}

/** What an organisation's managed settings hold of a part (docs/enterprise.md) */
export interface PartHeld {
  /** All of it: nobody here can use it */
  off?: true;
  /** What is limited, in a few words ("Only these models: acme/large"); '' where it is off */
  text: string;
}

/** What the project's own files say, for a part they may set */
export interface PartOfProject {
  /** '' while they say nothing of it */
  text: string;
  opens?: PartOpens;
}

export interface PartInfo {
  id: string;
  /** "Model", "Skills and commands" */
  name: string;
  /** One sentence on what it is */
  what: string;
  group: PartGroup;
  now: string;
  from: PartSource[];
  opens: PartOpens;
  /** Absent: an organisation leaves it as you have it, or there is none */
  held?: PartHeld;
  /** Absent: a project's files may not set it */
  project?: { text: string; opens: PartOpens };
}

export interface PartsRpc {
  /** The parts as they are in a folder (default: the one on screen) */
  'parts.list': (cwd?: string) => PartInfo[];
  /** Opens the file a part names (PartOpens), its own or the one of its project side */
  'parts.openFile': (id: string, side: 'user' | 'project') => void;
}

export interface PartsEvents {
  /** The parts of the folder on screen, once they differ from what was last given */
  'parts:changed': PartInfo[];
}
