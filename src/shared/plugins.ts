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
  /** What it has that this app does not use, a clause each */
  notes: string[];
  /** What is wrong with it: a part that could not be read */
  problems: string[];
}

/** An installed plugin */
export interface PluginInfo extends PluginFacts {
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  /** Its folder */
  dir: string;
}

/** A fetched plugin, not installed yet: what the user agrees to. `token` names the copy that would be installed. */
export interface PluginReview extends PluginFacts {
  token: string;
  /** Installed already: what is there now. The new copy takes its place. */
  replaces?: { version: string; commit: string; source: string };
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
  /** Installs what was reviewed */
  'plugins.install': (token: string) => PluginInfo[];
  /** Drops what was fetched */
  'plugins.cancel': (token: string) => void;
  /** Fetches an installed plugin again from where it came: its review, `same` when nothing changed */
  'plugins.check': (name: string) => PluginReview;
  'plugins.setEnabled': (name: string, on: boolean) => PluginInfo[];
  /** Its folder goes to the Trash */
  'plugins.remove': (name: string) => PluginInfo[];
}

export interface PluginsEvents {
  'plugins:changed': PluginInfo[];
}
