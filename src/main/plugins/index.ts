// Installing plugins (docs/plugins.md): a link or a folder (source.ts) is fetched and copied (fetch.ts), a marketplace
// in it is read (market.ts), what the plugin holds is laid out for the user to agree to (review.ts), and the copy that
// was looked at is put in place (service.ts), beside what the user had changed in the old one (edits.ts). The app takes
// setupPlugins from setup.ts; the silo command the service. What an installed plugin's files mean is workspace/plugins.ts. No Electron at load: the command runs without it.
export { pluginChanges } from './changes';
export { Plugins, type PluginsOptions, REMOVED_DIR } from './service';
export { parseSource, type PluginSource, showSource } from './source';
