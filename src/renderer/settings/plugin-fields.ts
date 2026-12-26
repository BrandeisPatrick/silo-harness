// The fields for the settings a plugin asks for (docs/plugins.md#settings-a-plugin-asks-for): in the card before it is
// installed, and with an installed one. A secret is never shown again: its field says that there is one.

import type { PluginSetting } from '../../shared/plugins';
import { button, newChip, row, segmented, selectControl, switchControl, textControl, type Row } from './ui.js';

const DEFAULT = '';

function control(s: PluginSetting, set: (value: unknown) => void): HTMLElement {
  if (s.type === 'boolean') return switchControl(s.value === true, set);
  if (s.choices) {
    const none = s.value === undefined ? [{ value: DEFAULT, label: 'Not set' }] : [];
    const all = [...none, ...s.choices.map((c) => ({ value: c, label: c }))];
    const value = typeof s.value === 'string' ? s.value : DEFAULT;
    return all.length <= 3 && s.choices.join('').length < 30 ? segmented(all, value, set) : selectControl(all, value, set);
  }
  if (s.secret) return textControl({ value: '', type: 'password', placeholder: s.set ? 'Saved' : '', width: 260, mono: true, onCommit: set });
  const text = [s.value ?? ''].flat().join('\n');
  const path = s.type === 'directory' || s.type === 'file';
  return textControl({ value: text, multiline: s.multiple, type: s.type === 'number' ? 'number' : 'text', placeholder: path ? '/Users/you/…' : '', mono: path, width: s.type === 'number' ? 100 : 260, onCommit: set });
}

/** A row for each setting; `set` gets a value when a field is left, or a choice made (`typing`: at every key as well, for a form with a button of its own) */
export function settingRows(plugin: string, settings: PluginSetting[], set: (setting: PluginSetting, value: unknown, r: Row) => void, typing = false): Row[] {
  return settings.map((s) => {
    const desc = [s.description, s.multiple ? 'One on each line.' : '', s.says ?? ''].filter(Boolean).join(' ');
    const r: Row = row({ id: `plugin-set-${plugin}-${s.key}`.replace(/[^\w-]+/g, '_'), title: s.title, desc, keywords: `plugin setting ${s.key}`, ...(s.required ? { pill: 'Required' } : {}) }, control(s, (v) => set(s, v, r)));
    const isNew = newChip(s);
    if (isNew) r.el.querySelector('.sp-row-title')?.append(isNew);
    if (s.secret && s.set) r.control.append(button('Clear', () => set(s, null, r)));
    const field = r.control.querySelector<HTMLInputElement | HTMLTextAreaElement>('.sp-input');
    if (typing && field) field.addEventListener('input', () => set(s, field.value, r));
    r.el.classList.add('sp-plug-setting');
    return r;
  });
}
