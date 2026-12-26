// What the window can do from a key and from the command palette (⌘K), each once: the keys themselves (renderer.ts), the
// shortcuts sheet and the palette all read this list, so none of them can say something else than the others.
// renderer.ts says what each action does and when it can.

import type { IconName } from '../icons.js';

export type ActionId =
  | 'palette' | 'new-session' | 'next-waiting' | 'compose' | 'search' | 'rename' | 'fork' | 'copy-reply' | 'stop' | 'background' | 'rewind' | 'voice'
  | 'sidebar' | 'browser' | 'diff' | 'terminal' | 'new-terminal' | 'flow' | 'mods-rail'
  | 'model' | 'mode' | 'folder' | 'settings' | 'customize' | 'cases' | 'scheduled' | 'new-task' | 'dreaming' | 'new-space' | 'shortcuts';

export interface Action {
  /** Absent: a key that only means something where the focus is (the browser's, a card's): the sheet has it, the palette not */
  id?: ActionId;
  label: string;
  keys?: string[];
  /** A second key, shown as "⌘↑ / ⌘↓" */
  alt?: string[];
  icon?: IconName;
  /** Other words the palette finds it by */
  also?: string;
}

/** In the order of the sheet, and of the palette before anything is typed */
export const ACTIONS: Action[] = [
  { id: 'palette', label: 'Command palette', keys: ['⌘', 'K'] },
  { id: 'new-session', label: 'New session', keys: ['⌘', 'N'], icon: 'plus', also: 'chat conversation' },
  { id: 'next-waiting', label: 'Next session that waits for you', keys: ['⌘', 'J'], icon: 'arrow-right', also: 'waiting approval card jump go' },
  { id: 'compose', label: 'Write a message', keys: ['⌘', 'L'], icon: 'pencil', also: 'chat bar composer focus prompt' },
  { id: 'search', label: 'Search sessions', keys: ['⌘', 'F'], icon: 'search', also: 'find history' },
  { id: 'rename', label: 'Rename session', keys: ['F2'], icon: 'pencil', also: 'title name' },
  { id: 'fork', label: 'Fork session', icon: 'git-branch', also: 'copy duplicate branch' },
  { id: 'copy-reply', label: 'Copy the last reply', keys: ['⌘', '⇧', 'C'], icon: 'copy' },
  { id: 'stop', label: 'Stop the run', keys: ['Esc'], icon: 'square', also: 'cancel abort' },
  { id: 'background', label: 'Let the running command go on in the background', keys: ['⌃', 'B'], icon: 'terminal', also: 'move detach' },
  { id: 'rewind', label: 'Rewind to a message…', keys: ['Esc', 'Esc'], icon: 'undo', also: 'undo back' },
  { id: 'voice', label: 'Speak a message, when voice input is on', keys: ['⌘', '⇧', 'M'], icon: 'mic', also: 'dictate microphone' },
  { id: 'sidebar', label: 'Toggle sidebar', keys: ['⌘', 'B'], icon: 'panel-left', also: 'show hide' },
  { id: 'browser', label: 'Toggle browser', keys: ['⌘', '⇧', 'B'], icon: 'globe', also: 'show hide open web page' },
  { id: 'diff', label: 'Toggle diff', keys: ['⌘', '⇧', 'D'], icon: 'file-diff', also: 'show hide open changes files commit' },
  { id: 'terminal', label: 'Toggle terminal', keys: ['⌘', '⇧', 'T'], icon: 'terminal', also: 'show hide open shell' },
  { id: 'new-terminal', label: 'New terminal tab', keys: ['⌘', 'T'], icon: 'terminal', also: 'shell' },
  { id: 'flow', label: 'Toggle flow', keys: ['⌘', '⇧', 'F'], icon: 'flow', also: 'show hide open flows agents' },
  { id: 'mods-rail', label: 'Toggle mods rail', keys: ['⌘', '⇧', 'E'], icon: 'puzzle', also: 'show hide panels' },
  { label: 'Larger or smaller text', keys: ['⌘', '+'], alt: ['⌘', '−'] },
  { label: 'Text at its usual size', keys: ['⌘', '0'] },
  { label: 'New browser tab', keys: ['⌘', '⇧', 'N'] },
  { label: 'Close browser tab', keys: ['⌘', 'W'] },
  { label: 'The address bar, in the browser', keys: ['⌘', 'L'] },
  { label: 'Find in page, in the browser', keys: ['⌘', 'F'] },
  { label: 'Zoom the page in or out, in the browser', keys: ['⌘', '+'], alt: ['⌘', '−'] },
  { label: 'The page at 100%, in the browser', keys: ['⌘', '0'] },
  { label: 'Page developer tools', keys: ['⌥', '⌘', 'I'] },
  { label: 'Clear the terminal you are in', keys: ['⌘', 'K'] },
  { id: 'model', label: 'Choose a model', icon: 'server', also: 'provider switch' },
  { id: 'mode', label: 'Choose a permission mode', icon: 'shield-check', also: 'ask accept edits auto plan bypass' },
  { label: 'Next permission mode', keys: ['⇧', 'Tab'] },
  { id: 'folder', label: 'Work in another folder', icon: 'folder', also: 'project directory machine change open' },
  { id: 'settings', label: 'Settings', keys: ['⌘', ','], icon: 'settings', also: 'preferences options' },
  { id: 'customize', label: 'Customize', icon: 'sliders', also: 'change parts page' },
  { id: 'cases', label: 'Cases', icon: 'circle-check', also: 'examples test expect try page' },
  { id: 'scheduled', label: 'Scheduled tasks', icon: 'clock', also: 'schedule cron page' },
  { id: 'new-task', label: 'New scheduled task', icon: 'clock', also: 'schedule cron every day' },
  { id: 'dreaming', label: 'Dreaming', icon: 'moon', also: 'dream suggestions page' },
  { id: 'new-space', label: 'New space…', icon: 'plus', also: 'customer client separate' },
  { label: 'Allow once, or submit answers', keys: ['⌘', '↵'] },
  { label: 'Deny, or skip questions', keys: ['Esc'] },
  { label: 'Move to the card that waits', keys: ['↓'], alt: ['Tab'] },
  { label: 'On the card: allow for the session or project', keys: ['A'], alt: ['P'] },
  { label: 'On the card: always allow what the skill asks for', keys: ['S'] },
  { label: 'On a question: pick an answer', keys: ['1'], alt: ['4'] },
  { label: 'Go back a page', keys: ['⌘', '['] },
  { label: 'New line in the chat bar', keys: ['⇧', '↵'] },
  { label: 'In an empty chat bar: the last message you sent', keys: ['↑'] },
  { label: 'Previous or next message you sent', keys: ['⌘', '↑'], alt: ['⌘', '↓'] },
  { label: 'Mention a file', keys: ['@'] },
  { label: "Add to the project's instructions", keys: ['#'] },
  { id: 'shortcuts', label: 'Keyboard shortcuts', keys: ['⌘', '/'], icon: 'keyboard', also: 'keys help' },
];

/** The action a ⌘ key stands for (Ctrl too), wherever the focus is; those of a key alone (Esc, F2) are renderer.ts's */
export function actionOfKeys(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): ActionId | undefined {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return undefined;
  const key = e.key === '?' ? '/' : e.key.toUpperCase();
  return ACTIONS.find(({ id, keys }) => {
    if (!id || keys?.[0] !== '⌘' || keys.at(-1) !== key) return false;
    // A sign can need the shift key on some keyboards; for a letter it makes another key of it
    return !/^[A-Z]$/.test(key) || keys.includes('⇧') === e.shiftKey;
  })?.id;
}
