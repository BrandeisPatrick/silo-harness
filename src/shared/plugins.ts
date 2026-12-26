// Plugins: a package of skills, commands, agents, hooks, MCP servers and mods, installed from a Git link or a folder
// (docs/plugins.md). What Settings → Plugins and the silo command see of them. Types only.

export type PluginPartKind = 'skill' | 'command' | 'agent' | 'flow' | 'case' | 'hook' | 'server' | 'mod';

/** One thing a plugin brings */
export interface PluginPart {
  kind: PluginPartKind;
  /** Its name in the app (`plugin:skill`), a hook's event and matcher, a server's own name */
  name: string;
  /** What it does (a description), or exactly what runs: a hook's command line, a server's command line or URL */
  detail: string;
  /** What goes along with that, a line each: "env NAME=value", "header Name: value", "cwd folder"; a secret setting by its name */
  with?: string[];
  /** A server's variables, read from your environment: "GITHUB_TOKEN", or "GITHUB_TOKEN → api.github.com" for one it is sent to */
  reads?: string[];
  /** What it decides or changes in the user's place, a sentence: a hook that answers approval cards, an agent with a prompt of its own, the script a case runs */
  says?: string;
  /** What the plugin's own files that it runs hold ("server.js 5477f1c0a2b3"): with another one it is another program */
  mark?: string;
  /** In an update's review: this part is new, or (`changed`) not as it was */
  isNew?: boolean;
  changed?: boolean;
}

export type PluginOptionValue = string | number | boolean | string[];

/** A setting a plugin asks for (`userConfig` in its manifest) */
export interface PluginOption {
  key: string;
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file';
  title: string;
  description: string;
  required: boolean;
  default?: PluginOptionValue;
  /** The values there are to pick from */
  choices?: string[];
  /** A list of text */
  multiple?: boolean;
  /** A token or a password: shown to nobody, the window and the model included */
  secret?: boolean;
  min?: number;
  max?: number;
}

/** … and what it is set to. A secret's value stays in the main process: `set` says there is one. */
export interface PluginSetting extends PluginOption {
  value?: PluginOptionValue;
  set?: boolean;
  /** In an update's review: what becomes of the value it has, a sentence or two */
  says?: string;
  /** … and that it is new, or (`changed`) has another value than before */
  isNew?: boolean;
  changed?: boolean;
}

/** Another plugin this one needs */
export interface PluginNeed {
  name: string;
  /** A range of versions ("^2.0") */
  version?: string;
  /** The marketplace it is in, when that is another one */
  marketplace?: string;
  /** Its Git link, for the one who installs it first */
  source?: string;
}

/** What a plugin's settings.json sets, one field each (one that lists rules: those that hold alike) */
export interface PluginSet {
  /** "theme", "permissions.allow", "providers.acme", "env.CI"; "userConfig.token" for a saved secret that an update sends to another host (`after`) */
  key: string;
  /** What it comes to, as text; a list has a line for each */
  after: string;
  /** What holds now ('' for nothing); absent for what is added to yours */
  before?: string;
  /** It loosens something, or sends something somewhere: why, in a few words. It applies only with a yes to this very value */
  asks?: string;
  /** … which it has */
  agreed?: boolean;
  /** You had said yes to another value, in the version before: what holds until you say it to this one ('' for nothing), and what that was */
  until?: { holds: string; had: string };
  /** The yes is the organisation's, which requires the plugin: nobody here takes it back */
  by?: 'organisation';
  /** It is for a setting of the plugin's that has no value yet */
  waits?: boolean;
  /** You set this yourself, so yours is used */
  yours?: boolean;
  /** In an update's review: not as it was; `changed`: it was there, with another value */
  isNew?: boolean;
  changed?: boolean;
}

/** A file of a plugin that you changed, met by an update: yours is kept over the plugin's unless you take theirs */
export interface PluginEdit {
  file: string;
  /** In your layer already (<config folder>/plugins/local/<plugin>) */
  kept?: boolean;
  /** What the new version does to the plugin's own file */
  theirs: 'same' | 'changed' | 'gone';
  /** Your change to it, line by line ("-", "+"); absent when it is no text, or not known */
  yours?: string;
  /** The new version's change to it */
  diff?: string;
}

/** A file of yours over the plugin's whose own one an update changed too */
export interface PluginMoved {
  file: string;
  theirs: 'changed' | 'gone';
  /** The version that did ('' when it has none) */
  version: string;
  /** You looked at both changes since: it is marked no longer */
  seen?: true;
}

/** A file that is not the same in an update */
export interface PluginFileChange {
  file: string;
  kind: 'changed' | 'new' | 'gone';
  /** Its text, line by line ("-", "+"); absent for one that goes, and for what is not shown (`note`) */
  diff?: string;
  note?: string;
  /** Of a flow: what decides and is different, a line each (FlowChange.decides) */
  decides?: string[];
}

/** What you answer to a review, by the plugin's name (one that comes with it has its own) */
export interface PluginAnswers {
  /** The settings you say yes to (PluginSet.key) */
  agree?: Record<string, string[]>;
  /** The files you changed where the new version's are to be used; the others stay yours */
  take?: Record<string, string[]>;
  /** The plugins whose folder is there without a record (PluginFacts.inWay), to go to the Trash for this one */
  over?: string[];
}

/** What a plugin says of itself, and what is in it */
export interface PluginFacts {
  name: string;
  /** Its display name, or its name */
  title: string;
  version: string;
  description: string;
  author: string;
  homepage: string;
  /** Where it comes from, as shown: "github.com/acme/tools", a folder */
  source: string;
  /** The commit it was taken from, 7 characters ('' for a folder) */
  commit: string;
  /** Its files have the signature of this public key; `by`: what the marketplace it is from calls it */
  signed?: { key: string; by?: string };
  parts: PluginPart[];
  /** What its settings.json sets, under your own settings */
  sets: PluginSet[];
  /** Its INSTRUCTIONS.md: every session is told it */
  instructions?: string;
  /** The settings it asks for */
  settings: PluginSetting[];
  needs: PluginNeed[];
  /** What it has that this app does not use, a clause each */
  notes: string[];
  /** What is wrong with it: a part that could not be read */
  problems: string[];
  /** Before an update: the files you changed that it meets */
  mine?: PluginEdit[];
  /** … and what else of the copy it replaces is not as it was installed */
  edited?: string;
  /** Before it is installed: a folder of its name is there that nothing says where it is from, and what is in it */
  inWay?: string;
}

/** A file of yours, or of the project you are in, with the name of a part of the plugin: that name stands for yours */
export interface PluginInstead {
  kind: 'flow' | 'agent' | 'skill' | 'case';
  name: string;
  file: string;
  whose: 'user' | 'project';
  /** … but not for this one: your organisation allows the plugin only as it was signed, so the plugin's goes first ("yours:claim" is yours) */
  behind?: true;
}

/** An installed plugin */
export interface PluginInfo extends PluginFacts {
  /** Its files' as they were installed: the same on every machine that has the same copy */
  hash: string;
  enabled: boolean;
  /** Why the organisation does not allow it: nothing of it is used, on or not */
  refused?: string;
  /** The organisation requires it: it stays on, and here */
  required?: boolean;
  /** … as this plugin, which it requires, needs it */
  neededBy?: string;
  installedAt: number;
  updatedAt: number;
  /** Its folder */
  dir: string;
  /** Where the last update that replaced files you had changed put yours */
  kept?: string;
  /** Your own files over the plugin's, and the folder they are in. `moved`: those whose own one an update changed too */
  local?: { dir: string; files: string[]; moved?: PluginMoved[] };
  /** The files of yours over it or in it that are not used: the organisation allows it only as it was signed */
  unused?: string[];
  /** Yours with the name of something in it */
  instead?: PluginInstead[];
  /** The version before, which it can go back to */
  before?: { version: string; commit: string; hash: string; updatedAt: number };
}

/** What `silo plugin list --json` says of each: the facts of the app's own list, and what a table of many machines asks */
export interface PluginReport extends PluginInfo {
  /** refused: by the organisation (`refused` says why), on or not */
  state: 'on' | 'off' | 'refused';
  /** Files that are not as they were installed: changed in its own folder, or taken out of it. null: it cannot be told which (or its folder is a link) */
  changed: string[] | null;
  /** What loosens or sends something and has a yes: whose, and to which value */
  yes: { key: string; value: string; by: 'you' | 'organisation' }[];
  /** … and what has none yet, so it is not used */
  waits: { key: string; value: string; asks: string }[];
}

/** A fetched plugin, not installed yet: what the user agrees to. `token` names the very copy that would be installed: another look at the same marketplace gets another. */
export interface PluginReview extends PluginFacts {
  token: string;
  /** Installed already: what is there now. The new copy takes its place. `other`: it is another plugin of that name, from somewhere else, so nothing of the old one's goes to it */
  replaces?: { version: string; commit: string; source: string; other?: boolean };
  /** The plugins it needs that are installed with it, those first that others need: each to be agreed to like this one */
  brings: PluginFacts[];
  /** In an update: the names of what the new version no longer has */
  gone: string[];
  /** … and the files that are not the same, with their text */
  changes?: PluginFileChange[];
  /** The new copy is the same as the installed one … */
  same?: boolean;
  /** … but from another place, or at another branch or tag: installing it changes where its updates come from, and nothing else */
  moves?: boolean;
}

/** A link that holds several plugins (a marketplace): pick one */
export interface PluginCatalog {
  token: string;
  name: string;
  description: string;
  source: string;
  /** What cannot be said of its plugins before one is fetched */
  note?: string;
  plugins: { name: string; description: string; version: string; installed: boolean; problem?: string }[];
}

export type PluginFetched = { review: PluginReview } | { catalog: PluginCatalog };

export interface PluginsRpc {
  /** The installed plugins, by name */
  'plugins.list': () => PluginInfo[];
  /** What is wrong with the file that says which are installed, or where it was put aside; null for nothing */
  'plugins.note': () => string | null;
  /** Fetches a link or a folder. Nothing of it runs and nothing is installed */
  'plugins.fetch': (source: string) => PluginFetched;
  /** One plugin of a catalog */
  'plugins.pick': (token: string, name: string) => PluginReview;
  /** Installs what was reviewed, with values for its settings and your answers */
  'plugins.install': (token: string, values?: Record<string, unknown>, answers?: PluginAnswers) => PluginInfo[];
  /** Says yes, or no longer, to a setting of a plugin's settings.json. `shown`: what it said when you did (PluginSet.after) */
  'plugins.agree': (name: string, key: string, yes: boolean, shown?: string) => PluginInfo[];
  /** Puts the version before back */
  'plugins.rollback': (name: string) => PluginInfo[];
  /** Both changes to a file of yours whose own one an update changed too (PluginInfo.local.moved); it is marked no longer */
  'plugins.difference': (name: string, file: string) => PluginEdit;
  /** The plugin's own is used in its place: yours goes beside the plugin (PluginInfo.kept) */
  'plugins.useOwn': (name: string, file: string) => PluginInfo[];
  /** Drops what was fetched */
  'plugins.cancel': (token: string) => void;
  /** Fetches an installed plugin again from where it came: its review, `same` when nothing changed */
  'plugins.check': (name: string) => PluginReview;
  'plugins.setEnabled': (name: string, on: boolean) => PluginInfo[];
  /** Values for settings of a plugin, by key; null or '' puts one back to its default */
  'plugins.setOptions': (name: string, values: Record<string, unknown>) => PluginInfo[];
  /** Its folder goes to the Trash */
  'plugins.remove': (name: string) => PluginInfo[];
}

export interface PluginsEvents {
  'plugins:changed': PluginInfo[];
}
