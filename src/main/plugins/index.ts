// Installing plugins (docs/plugins.md): a link or a folder (source.ts) is fetched and copied (fetch.ts), a marketplace
// in it is read (market.ts), what the plugin holds is laid out for the user to agree to (review.ts), and the copy that
// was looked at is put in place (service.ts), under what the user had changed in the old one (edits.ts). What an
// organisation requires is got by itself and kept (required.ts). For the one who makes a plugin: make.ts and check.ts.
// The app takes setupPlugins from setup.ts; the silo command the plugins of required.ts, and the texts it prints
// (terminal.ts). What an installed plugin's files mean is workspace/plugins.ts. No Electron at load: the command runs
// without it.
export { pluginChanges } from './changes';
export { checkPlugin } from './check';
export { fromProject } from './from-project';
export { needOf, newPlugin } from './make';
export { Plugins } from './required';
export { type PluginsOptions, REMOVED_DIR } from './service';
export { signPlugin } from './signature';
export { parseSource, type PluginSource, showSource } from './source';
export { checkText, differenceText, editText, fromText, listText, partsLine, reviewText, settingLines, setText } from './terminal';
