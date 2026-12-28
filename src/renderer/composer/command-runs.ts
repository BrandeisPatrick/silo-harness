// What the window's own slash commands do (window-commands.ts lists them). Each uses a part that is there: an action, a
// page of Settings, a menu, a form. What cannot be done now is said, and what was typed goes back into the chat bar.

import type { AppConfig, SkillInfo } from '../../shared/types';
import type { createHeader, createStatusLine } from '../bars/index.js';
import { byId, formatCount } from '../dom.js';
import { tilde } from '../home.js';
import { rpc } from '../rpc.js';
import type { SlashMenu } from './slash-menu.js';
import { helpText, type WindowCommandName } from './window-commands.js';

/** One that was typed */
export interface CommandCall {
  session: string;
  /** What was written after it */
  words: string;
  /** Shows what was typed as a row of the transcript */
  row(): void;
  /** A card, or a quiet line, in the transcript */
  card(markdown: string): void;
  note(text: string): void;
  /** Sends a message as if it had been typed */
  send(text: string): Promise<void>;
}

export type CommandRuns = Record<WindowCommandName, (c: CommandCall) => string | void | Promise<string | void>>;

export interface CommandRunsDeps {
  /** The window's actions (renderer.ts): each what it does, and whether it can now */
  act: Record<'new-session' | 'model' | 'rewind' | 'search', { run(): void; can?(): boolean }>;
  /** The mode and the model of the session on screen */
  header: Pick<ReturnType<typeof createHeader>, 'currentMode' | 'setMode' | 'setModelNamed' | 'choice'>;
  statusLine: Pick<ReturnType<typeof createStatusLine>, 'running' | 'compacting' | 'compactNow' | 'contextMeter'>;
  openSettings(section?: string): void;
  showPaneTab(tab: 'diff'): void;
  /** Opens the commit form (side-pane/commit-form.ts) */
  commit(message: string, ready: () => void): Promise<boolean>;
  addMcpCard(): Promise<void>;
  listSkills(): Promise<SkillInfo[]>;
  slashItems: SlashMenu['slashItems'];
  config(): AppConfig;
}

/** What /skills shows (Markdown) */
function skillsText(all: SkillInfo[]): string {
  if (!all.length) return 'No skills yet. Add one under `.silo-harness/skills`.';
  const off = all.filter((sk) => sk.off).map((sk) => `\`${sk.name}\``);
  const list = all
    .filter((sk) => !sk.off)
    // A skill with `user-invocable: false` has no slash command: its name shows bare, marked as the agent's
    .map((sk) => {
      const typed = sk.userInvocable !== false;
      return `- \`${typed ? '/' : ''}${sk.name}\` ${sk.description || 'No description'} *(${sk.source}${typed ? '' : ', agent only'})*`;
    });
  return `**Skills**\n\n${list.join('\n')}${off.length ? `\n\nTurned off in Settings → Skills: ${off.join(', ')}` : ''}`;
}

export function createCommandRuns(d: CommandRunsDeps): CommandRuns {
  const settings = (section?: string) => (): void => d.openSettings(section);
  const fresh = (): void => d.act['new-session'].run();

  async function statusText(): Promise<string> {
    const { model, provider, effort, mode } = d.header.choice();
    const cfg = d.config();
    const context = d.statusLine.contextMeter.get();
    const app = await rpc('app.info').catch(() => null);
    return `**Status**\n\n${[
      `Model: ${model ? `\`${model}\`` : 'none yet'} on ${provider}${effort ? `, effort ${effort}` : ''}`,
      `Permission mode: ${mode}`,
      `Folder: ${[cfg.workingDirectory, ...(cfg.folders ?? [])].map((f) => `\`${tilde(f)}\``).join(', ')}`,
      ...(context ? [`Context: ${formatCount(context.tokens)} of ${formatCount(context.limit)} tokens`] : []),
      ...(app ? [`${app.name} ${app.version}`] : []),
    ].map((line) => `- ${line}`).join('\n')}`;
  }

  return {
    agents: settings('agents'),
    clear: fresh,
    new: fresh,
    async commit(c) {
      if (!(await d.commit(c.words, () => d.showPaneTab('diff')))) c.note('Nothing to commit here.');
    },
    compact(c) {
      // Not sent anywhere: it goes back into the chat bar for after the run
      if (d.statusLine.running()) return 'Compact after the run ends, or stop it with Esc.';
      if (d.statusLine.compacting()) return 'Already compacting.';
      c.row();
      void d.statusLine.compactNow(c.session, c.words);
    },
    config: settings(),
    context(c) {
      const meter = byId('context-meter');
      if (meter.hidden) c.note('Nothing in the context yet.');
      else meter.click();
    },
    diff: () => d.showPaneTab('diff'),
    async help(c) {
      c.row();
      c.card(helpText((await d.slashItems()).commands));
    },
    hooks: settings('hooks'),
    async mcp(c) {
      c.row();
      await d.addMcpCard();
    },
    memory: settings('instructions'),
    model: (c) => (c.words ? d.header.setModelNamed(c.words) : d.act.model.run()),
    permissions: settings('permissions'),
    async plan(c) {
      if (d.header.currentMode() !== 'plan') await d.header.setMode('plan');
      // (an organisation may not allow it, which the mode's button says)
      if (d.header.currentMode() === 'plan' && c.words) await c.send(c.words);
    },
    plugins: settings('plugins'),
    resume(c) {
      d.act.search.run();
      const field = byId<HTMLInputElement>('session-search');
      if (!c.words) return;
      field.value = c.words;
      field.dispatchEvent(new Event('input'));
    },
    rewind(c) {
      if (d.statusLine.running()) return 'Rewind after the run ends, or stop it with Esc.';
      if (d.act.rewind.can?.() === false) return c.note('Nothing to go back to yet.');
      d.act.rewind.run();
    },
    async skills(c) {
      c.row();
      c.card(skillsText(await d.listSkills()));
    },
    async status(c) {
      c.row();
      c.card(await statusText());
    },
    usage: settings('usage'),
  };
}
