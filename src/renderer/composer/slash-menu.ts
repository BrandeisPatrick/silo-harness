// The "/" menu above the composer: the skills and the commands that match what was typed, with the keyboard moving the
// selection and ↵/Tab inserting it. The commands are the window's own (window-commands.ts) and the registered ones
// (app.commands), those of mods before all others.

import type { CommandInfo, SkillInfo } from '../../shared/types';
import { escapeHtml } from '../dom.js';
import { orderedCommands, type SlashItem } from './window-commands.js';

export interface SlashMenuDeps {
  menu: HTMLElement;
  input: HTMLTextAreaElement;
  listSkills(): Promise<SkillInfo[]>;
  /** The commands registered in the main process (app.commands) */
  registeredCommands(): Promise<CommandInfo[]>;
  /** Only one menu at a time above the composer */
  closeMentions(): void;
  /** The composer grew or shrank with what was inserted */
  autosize(): void;
}

export interface SlashMenu {
  hideSlashMenu(): void;
  /** Shows the rows that match the composer's text (a "/" and a word), or hides the menu */
  updateSlashMenu(): Promise<void>;
  moveSlashSelection(delta: number): void;
  /** Puts the selected one in the chat bar. False with `enter` when it stands there already, whole: that sends it. */
  acceptSlashSelection(enter?: boolean): boolean;
  /** Every skill, and every command. The command palette lists them too. */
  slashItems(): Promise<{ skills: SlashItem[]; commands: SlashItem[] }>;
  /** The chat bar begins with this one; what else is written there stays behind it */
  putCommand(name: string): void;
}

export function createSlashMenu({ menu: slashMenu, input: inputEl, listSkills, registeredCommands, closeMentions, autosize }: SlashMenuDeps): SlashMenu {
  let shown: SlashItem[] = [];
  let slashIndex = 0;

  function hideSlashMenu(): void {
    slashMenu.hidden = true;
    slashMenu.innerHTML = '';
    shown = [];
  }

  async function slashItems(): Promise<{ skills: SlashItem[]; commands: SlashItem[] }> {
    const [skills, registered] = await Promise.all([listSkills(), registeredCommands()]);
    const items = registered.map((c): SlashItem => ({ name: c.name, description: c.description, argumentHint: c.argsHint, path: '', source: c.source === 'mod' ? 'user' : 'bundled', tag: c.source === 'mod' ? 'mod' : 'command' }));
    return { skills: skills.filter((sk) => sk.userInvocable !== false && !sk.off), commands: orderedCommands(items, skills) };
  }

  function putCommand(name: string): void {
    inputEl.value = `/${name} ${inputEl.value.replace(/^\/[\w:.-]*(\s+|$)/, '')}`;
    autosize();
    inputEl.focus();
    inputEl.setSelectionRange(inputEl.value.length, inputEl.value.length);
  }

  async function updateSlashMenu(): Promise<void> {
    const value = inputEl.value;
    const m = /^\/([\w:.-]*)$/.exec(value);
    if (!m) return hideSlashMenu();
    const prefix = m[1].toLowerCase();
    // A plugin's is found by its own name too: /review finds /format-tools:review
    const fits = (name: string) => name.startsWith(prefix) || (!!prefix && name.slice(name.lastIndexOf(':') + 1).startsWith(prefix));
    const all = await slashItems();
    const skills = all.skills.filter((sk) => fits(sk.name.toLowerCase()));
    if (inputEl.value !== value) return;
    const starts = (sk: SkillInfo) => sk.name.toLowerCase().startsWith(prefix);
    skills.sort((a, b) => Number(starts(b)) - Number(starts(a)));
    const commands = all.commands.filter((c) => c.name.toLowerCase().startsWith(prefix));
    shown = [...skills, ...commands];
    if (!shown.length) return hideSlashMenu();
    // What stands there whole is the one Enter runs
    slashIndex = Math.max(0, shown.findIndex((sk) => sk.name.toLowerCase() === prefix));
    slashMenu.innerHTML = '';
    const scroll = document.createElement('div');
    scroll.className = 'slash-scroll';
    const section = (label: string, list: SlashItem[], offset: number, builtin: boolean) => {
      if (!list.length) return;
      scroll.insertAdjacentHTML('beforeend', `<div class="slash-label">${label}</div>`);
      list.forEach((sk, k) => {
        const i = offset + k;
        const row = document.createElement('div');
        row.className = 'slash-item' + (i === slashIndex ? ' active' : '');
        row.setAttribute('role', 'option');
        const hint = sk.argumentHint ? `${escapeHtml(sk.argumentHint)} · ` : '';
        row.innerHTML = `<span class="name">/${escapeHtml(sk.name)}</span><span class="desc">${hint}${escapeHtml(sk.description)}</span><span class="src">${sk.tag ? escapeHtml(sk.tag) : builtin ? 'command' : escapeHtml(sk.source)}</span>`;
        row.onmousedown = (e) => {
          e.preventDefault();
          slashIndex = i;
          acceptSlashSelection();
        };
        row.onmousemove = () => {
          if (slashIndex !== i) {
            slashIndex = i;
            highlightSlash();
          }
        };
        scroll.appendChild(row);
      });
    };
    section('Skills', skills, 0, false);
    section('Commands', commands, skills.length, true);
    slashMenu.appendChild(scroll);
    slashMenu.insertAdjacentHTML('beforeend', '<div class="slash-foot"><span><kbd>↵</kbd><kbd>tab</kbd> insert</span><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>esc</kbd> close</span></div>');
    closeMentions();
    slashMenu.hidden = false;
  }

  function highlightSlash(): void {
    slashMenu.querySelectorAll('.slash-item').forEach((el, i) => el.classList.toggle('active', i === slashIndex));
    slashMenu.querySelectorAll('.slash-item')[slashIndex]?.scrollIntoView({ block: 'nearest' });
  }

  function moveSlashSelection(delta: number): void {
    if (!shown.length) return;
    slashIndex = (slashIndex + delta + shown.length) % shown.length;
    highlightSlash();
  }

  function acceptSlashSelection(enter = false): boolean {
    const sk = shown[slashIndex];
    if (!sk) return false;
    hideSlashMenu();
    if (enter && inputEl.value.toLowerCase() === `/${sk.name.toLowerCase()}`) return false;
    putCommand(sk.name);
    return true;
  }

  return { hideSlashMenu, updateSlashMenu, moveSlashSelection, acceptSlashSelection, slashItems, putCommand };
}
