// The chat bar's parts: the "#" memory shortcut, message history and Esc Esc (composer.ts), image attachments and their
// thumbnails (attachments.ts), the queue of messages sent while a run works (queue.ts), @ file mentions and their chips
// (mentions.ts), the "/" menu (slash-menu.ts), the window's own commands (window-commands.ts) and what they do (command-runs.ts), files dropped on the window (drop-files.ts), voice input (voice.ts) and the wiring of them all into the chat bar (composer-view.ts).
export { type AddResult, attachmentLabel, createAttachmentTray, dataUrlToBlob, type ImageInput, imageType } from './attachments.js';
export { createComposerHistory, createDoublePress, createInstructionFiles, memoryText, oneLine } from './composer.js';
export { createComposerView } from './composer-view.js';
export { appendWithMentions, createMentionPicker, normalizeMention } from './mentions.js';
export { type ComposerDrafts, messageId } from './drafts.js';
export { setupDropFiles } from './drop-files.js';
export { createGoalStrip } from './goal-strip.js';
export { createQueueList } from './queue.js';
export { createCommandRuns } from './command-runs.js';
export { createSlashMenu, type SlashMenu } from './slash-menu.js';
export { createVoiceInput } from './voice.js';
