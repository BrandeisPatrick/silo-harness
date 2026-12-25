// Plugins: a package of skills, commands, agents, hooks, MCP servers and mods, installed from a Git link or a folder
// (docs/plugins.md). What Settings → Plugins and the silo command see of them. Types only.

export type PluginPartKind = 'skill' | 'command' | 'agent' | 'hook' | 'server' | 'mod';

/** One thing a plugin brings */
export interface PluginPart {
  kind: PluginPartKind;
  /** Its name in the app (`plugin:skill`), a hook's event and matcher, a server's own name */
  name: string;
  /** What it does (a description), or exactly what runs: a hook's command line, a server's command line or URL */
  detail: string;
  /** A server's variables, read from your environment: "GITHUB_TOKEN", or "GITHUB_TOKEN → api.github.com" for one it is sent to */
  reads?: string[];
  /** In an update's review: this part is new, or not as it was */
  isNew?: boolean;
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
}

/** Another plugin this one needs */
export interface PluginNeed {
  name: string;
  /** A range of versions ("^2.0") */
  version?: string;
  /** The marketplace it is in, when that is another one */
  marketplace?: string;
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
  parts: PluginPart[];
  settings: PluginSetting[];
  needs: PluginNeed[];
  /** What it has that this app does not use, a clause each */
  notes: string[];
  /** What is wrong with it: a part that could not be read */
  problems: string[];
  /** Before an update: the files the user changed in the copy it replaces, and where theirs are kept */
  edited?: string;
}

/** An installed plugin */
export interface PluginInfo extends PluginFacts {
  enabled: boolean;
  /** Why the organisation does not allow it: nothing of it is used, on or not */
  refused?: string;
  installedAt: number;
  updatedAt: number;
  /** Its folder */
  dir: string;
  /** Where files the user had changed were kept by the last update that replaced some */
  kept?: string;
}

/** A fetched plugin, not installed yet: what the user agrees to. `token` names the very copy that would be installed: another look at the same marketplace gets another. */
export interface PluginReview extends PluginFacts {
  token: string;
  /** Installed already: what is there now. The new copy takes its place. */
  replaces?: { version: string; commit: string; source: string };
  /** The plugins it needs that are installed with it, those first that others need: each to be agreed to like this one */
  brings: PluginFacts[];
  /** In an update: the names of what the new version no longer has */
  gone: string[];
  /** The new copy is the same as the installed one */
  same?: boolean;
}

/** A link that holds several plugins (a marketplace): pick one */
export interface PluginCatalog {
  token: string;
  name: string;
  description: string;
  source: string;
  plugins: { name: string; description: string; version: string; installed: boolean; problem?: string }[];
}

export type PluginFetched = { review: PluginReview } | { catalog: PluginCatalog };

export interface PluginsRpc {
  /** The installed plugins, by name */
  'plugins.list': () => PluginInfo[];
  /** Fetches a link or a folder. Nothing of it runs and nothing is installed */
  'plugins.fetch': (source: string) => PluginFetched;
  /** One plugin of a catalog */
  'plugins.pick': (token: string, name: string) => PluginReview;
  /** Installs what was reviewed, with values for its settings */
  'plugins.install': (token: string, values?: Record<string, unknown>) => PluginInfo[];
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
