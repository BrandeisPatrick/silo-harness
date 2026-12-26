// Settings → Developer: the settings.json files (what each sets, opening and trusting them), the way to the network and
// the check of it (network-card.ts), this Mac (the command-line tool, the data and config folders, the runtime), and Reset: deleting
// every session, every mod of yours, the app's saved settings, or everything (full-reset.ts).
//
// Configuration files and About were pages of their own; their old targets land here (model.ts LEGACY_SECTIONS).

import type { CliStatus } from '../../shared/providers';
import type { HistoryStats } from '../../shared/history';
import type { ModInfo } from '../../shared/mods';
import type { AppInfo, ClaudeFileInfo, ManagedInfo, ProjectAddress, SettingsFileInfo, SettingsInfo } from '../../shared/settings-info';
import { h } from '../dom.js';
import { onPush } from '../rpc.js';
import { fileState } from './model.js';
import { actions, button, card, cardAction, chip, iconButton, note, pathDesc, row, sectionTitle, type CardEl, type Row } from './ui.js';
import { tilde } from '../home.js';
import { claudeFound } from './claude-found.js';
import type { Ctx, Section } from './ctx.js';
import { resetRows } from './full-reset.js';
import { networkCard } from './network-card.js';
import { askProjectTrust } from './trust-dialog.js';

export interface DeveloperDeps {
  /** The files and the fields they own (the page shows those fields read-only, with a lock) */
  onInfo(info: SettingsInfo | null): void;
  /** The app's version, for the line under the navigation */
  onVersion(version: string): void;
}

export function developerSection(ctx: Ctx, deps: DeveloperDeps): Section {
  const el = h('section', {}, sectionTitle('Developer'));
  const files = filesCard(ctx, deps.onInfo);
  const network = networkCard(ctx);
  const mac = macCard(ctx);
  const reset = resetCard(ctx);
  el.append(files.card, network.card, mac.card, reset.card);
  return {
    id: 'developer',
    el,
    async load() {
      const [, , info] = await Promise.all([files.load(), network.load(), mac.load(), reset.load()]);
      if (info) deps.onVersion(info.version);
      return 'ok';
    },
  };
}

// ---------- Configuration files ----------

function filesCard(ctx: Ctx, onInfo: (info: SettingsInfo | null) => void): { card: CardEl; load(): Promise<void> } {
  const c = card('Configuration files');
  const found = claudeFound(ctx, 'environment');
  const reload = iconButton('refresh', 'Read the files again', async (b) => {
    b.disabled = true;
    b.classList.add('spinning');
    try {
      render(await ctx.call('settings.reload'));
    } catch (err) {
      showError(ctx.cleanError(err));
    } finally {
      b.disabled = false;
      b.classList.remove('spinning');
    }
  });
  reload.id = 'files-reload';
  cardAction(c, reload);

  function showError(message: string): void {
    c.body.replaceChildren(note(`Couldn't read the files: ${message}`, 'error'));
  }

  function fileRows(f: SettingsFileInfo): HTMLElement[] {
    const project = f.scope === 'project';
    const st = fileState(f);
    const keys = f.keys.filter((k) => !k.startsWith('env.')).map((k) => (k.startsWith('hooks.') ? `${k} (runs commands)` : k));
    const envs = f.keys.filter((k) => k.startsWith('env.')).map((k) => k.slice(4));
    const rules = f.rules ? `${f.rules} ask or deny rule${f.rules === 1 ? '' : 's'}, in effect already` : '';
    const sets = [keys.join(', '), rules, envs.length ? `environment: ${envs.join(', ')}` : ''].filter(Boolean).join(' · ');
    const fileRow: Row = row(
      {
        id: `file-${f.scope}`,
        title: project ? 'Project settings' : 'Your settings',
        desc: '',
        // The old Configuration files page's words: "What it sets", "Read the files again"
        keywords: `settings.json file path open reveal configuration files what it sets fields read the files again reload refresh after you edit a file ${project ? '' : 'env environment variables proxy HTTPS_PROXY NO_PROXY'} ${sets}`,
      },
      actions(
        button(f.exists ? 'Open' : 'Create', async () => {
          try {
            await ctx.call('settings.open', f.scope);
          } catch (err) {
            fileRow.problem(ctx.cleanError(err));
          }
        }, { icon: 'external-link', aria: `${f.exists ? 'Open' : 'Create'} ${f.path}` }),
        button('Reveal', async () => {
          try {
            await ctx.call('app.reveal', project ? 'project' : 'configDir');
          } catch (err) {
            fileRow.problem(ctx.cleanError(err));
          }
        }, { icon: 'folder', aria: `Reveal ${f.path}` }),
      ),
    );
    pathDesc(fileRow, f.path);
    fileRow.el.querySelector('.sp-row-title')!.append(chip(st.label, st.tone));
    // One muted line: the keys it sets (none: no line)
    if (f.exists && sets) {
      const meta = h('div', { class: 'sp-row-meta', title: sets }, sets);
      fileRow.descEl.after(meta);
    }
    if (f.error) fileRow.problem(`It is not a JSON object: ${f.error}`);
    else if (f.invalid.length) fileRow.problem(`Skipped: ${f.invalid.map((i) => `${i.key}: ${i.message}`).join('; ')}`);
    const out = [fileRow.el];

    const commands = f.hookCommands ?? [];
    if (project && f.exists && !f.error) {
      const trusted = f.trusted && !f.changed;
      const trustRow: Row = row(
        {
          id: 'file-project-trust',
          title: trusted ? 'Applied to this project' : f.changed ? 'Changed since you approved' : 'Apply this file',
          desc: trusted ? (commands.length ? 'In effect here; it runs commands.' : 'In effect while this project is open.') : f.changed ? 'It is off until you agree to what is different.' : 'See first what it changes.',
          keywords: 'trust approve apply project',
        },
        button(trusted ? 'Stop applying' : 'Review…', async (b) => {
          b.disabled = true;
          try {
            if (trusted) return render(await ctx.call('settings.trustProject', false));
            const changes = await ctx.call('settings.projectChanges');
            const addresses = changes && (await askProjectTrust(changes));
            if (changes && addresses) return render(await ctx.call('settings.trustProject', true, { hash: changes.hash, addresses }));
          } catch (err) {
            trustRow.problem(ctx.cleanError(err));
          }
          b.disabled = false;
        }, { primary: !trusted, icon: trusted ? undefined : 'shield-check' }),
      );
      out.push(trustRow.el);
      // An address it brings for a provider that you did not say yes to: that provider is not used until you do
      if (trusted) for (const a of f.addresses ?? []) if (!a.allowed) out.push(addressRow(f, a).el);
    }
    return out;
  }

  /** This copy is managed: where the file is, and each thing it holds */
  function managedRow(m: ManagedInfo): HTMLElement {
    const r = row({ id: 'file-managed', title: 'Managed by your organisation', desc: '', keywords: `managed settings organisation organization company admin policy locked locks enterprise ${m.path} ${m.locks.map((l) => l.text).join(' ')}` });
    pathDesc(r, m.path);
    const held = m.locks.length;
    r.el.querySelector('.sp-row-title')!.append(chip(m.stop ? 'No run can start' : 'Applied', m.stop ? 'danger' : 'ok'));
    if (held) r.descEl.after(h('ul', { class: 'sp-managed-locks' }, ...m.locks.map((l) => h('li', { title: l.key }, l.text))));
    const wrong = [...(m.stop ? [m.stop] : []), ...(m.lacks ?? []).filter((l) => !m.stop?.includes(l)), ...m.problems.map((p) => `${p.key}: ${p.message}`)];
    if (wrong.length) r.problem(wrong.join('\n'));
    return r.el;
  }

  /** One of Claude Code's: only its ask and deny rules count, and they do so by themselves */
  function claudeRow(f: ClaudeFileInfo): HTMLElement {
    const r = row({ id: `file-claude-${f.scope}`, title: f.scope === 'user' ? 'Claude Code, yours' : 'Claude Code, this project', desc: '', keywords: 'claude code .claude settings.json settings.local.json deny ask rules' });
    pathDesc(r, f.path);
    if (f.rules) r.descEl.after(h('div', { class: 'sp-row-meta' }, `${f.rules} ask or deny rule${f.rules === 1 ? '' : 's'}, in effect`));
    if (f.error) r.problem(`This file ${f.error}. Its rules do not hold here.`);
    else if (f.invalid.length) r.problem(`Skipped: ${f.invalid.map((i) => `${i.key}: ${i.message}`).join('; ')}`);
    return r.el;
  }

  function addressRow(f: SettingsFileInfo, a: ProjectAddress): Row {
    const r: Row = row(
      { id: `file-address-${a.host.replace(/[^a-z0-9]+/gi, '-')}`, title: `Provider at ${a.host}`, desc: 'Not used: your conversation would go there.', keywords: 'trust allow project provider address conversation' },
      button('Allow…', async (b) => {
        if (!(await ctx.confirm({ title: `Send your conversation to ${a.host}?`, description: 'This project’s settings name it as a provider. Only you know whether it is one you trust.', confirmLabel: 'Allow', icon: 'shield-check' }))) return;
        b.disabled = true;
        try {
          render(await ctx.call('settings.trustProject', true, { hash: f.hash ?? '', addresses: [a.origin] }));
        } catch (err) {
          r.problem(ctx.cleanError(err));
          b.disabled = false;
        }
      }),
    );
    return r;
  }

  function render(info: SettingsInfo): void {
    c.body.replaceChildren(...(info.managed ? [managedRow(info.managed)] : []));
    for (const scope of ['user', 'project'] as const) {
      const f = info.files.find((x) => x.scope === scope);
      if (f) c.body.append(...fileRows(f));
    }
    for (const f of info.claude ?? []) if (f.rules || f.error || f.invalid.length) c.body.append(claudeRow(f));
    c.body.append(found.el);
    onInfo(info);
    ctx.refreshSearch();
  }

  onPush('settings:changed', (info) => {
    if (info && typeof info === 'object' && Array.isArray(info.files)) render(info);
  });

  return {
    card: c,
    async load() {
      try {
        c.hidden = false;
        render(await ctx.call('settings.info'));
        void found.load();
      } catch (err) {
        onInfo(null);
        if (ctx.isUnknown(err)) c.hidden = true;
        else showError(ctx.cleanError(err));
      }
    },
  };
}

// ---------- This Mac ----------

function macCard(ctx: Ctx): { card: CardEl; load(): Promise<AppInfo | null> } {
  // The command-line tool: a link on the PATH to the bundled `silo`
  const cliInstall = button('Install', () => void cliAction('cli.install', cliInstall), { icon: 'terminal' });
  const cliRemove = button('Remove', () => void cliAction('cli.uninstall', cliRemove));
  const cli = row({ id: 'cli', title: 'Command line tool', desc: '', keywords: 'cli command terminal shell silo open-harness path install agent claude code provider link about' }, actions(cliInstall, cliRemove));
  const showCli = (st: CliStatus | null) => {
    if (!st) {
      cli.el.hidden = true;
      return;
    }
    cli.el.hidden = false;
    const dir = tilde(st.link.replace(/\/silo$/, ''));
    cli.setDesc(!st.available ? 'Not in this copy of the app.' : st.installed ? `Linked as ${tilde(st.link)}` : `Links silo in ${dir}`);
    cli.descEl.title = st.command;
    cli.problem(st.conflict ? st.conflict : st.installed && !st.onPath ? `${dir} is not on your PATH; add it in your shell profile.` : null);
    cliInstall.hidden = st.installed;
    cliInstall.disabled = !st.available || Boolean(st.conflict);
    cliRemove.hidden = !st.installed;
  };
  async function cliAction(method: 'cli.install' | 'cli.uninstall', btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true;
    try {
      showCli(await ctx.call(method));
      cli.saved();
    } catch (err) {
      cli.problem(ctx.cleanError(err));
    } finally {
      btn.disabled = false;
    }
  }

  const reveal = (which: 'userData' | 'configDir', r: () => Row) =>
    button('Reveal', async () => {
      try {
        await ctx.call('app.reveal', which);
      } catch (err) {
        r().problem(ctx.cleanError(err));
      }
    }, { icon: 'folder' });
  const data: Row = row({ id: 'about-data', title: 'Data folder', desc: '', keywords: 'sessions history config.json userdata about' }, reveal('userData', () => data));
  const conf: Row = row({ id: 'about-config', title: 'Config folder', desc: '', keywords: 'settings.json skills mods about' }, reveal('configDir', () => conf));
  const runtime = row({ id: 'about-versions', title: 'Runtime', desc: '', keywords: 'electron chrome node version about silo harness macos' });
  runtime.el.classList.add('sp-muted-row');
  const timing = ctx.switchField({ id: 'timingLog', title: 'Timing log', desc: 'How long each run took, in the data folder. It is not sent anywhere.', keywords: 'telemetry analytics usage data tracking privacy statistics performance log', field: 'timingLog', unset: true });
  const c = card('This Mac', cli, data, conf, timing, runtime);

  return {
    card: c,
    async load() {
      try {
        showCli(await ctx.call('cli.status'));
      } catch {
        showCli(null);
      }
      let info: AppInfo;
      try {
        info = await ctx.call('app.info');
      } catch (err) {
        data.el.hidden = conf.el.hidden = runtime.el.hidden = ctx.isUnknown(err);
        if (!ctx.isUnknown(err)) data.problem(ctx.cleanError(err));
        return null;
      }
      data.el.hidden = conf.el.hidden = runtime.el.hidden = false;
      pathDesc(data, info.userData);
      pathDesc(conf, info.configDir);
      runtime.setDesc(`Electron ${info.electron} · Chrome ${info.chrome} · Node ${info.node}`);
      runtime.descEl.title = `${info.name} ${info.version} · ${info.platform === 'darwin' ? 'macOS' : info.platform} ${info.arch}`;
      return info;
    },
  };
}

// ---------- Reset ----------

function resetCard(ctx: Ctx): { card: CardEl; load(): Promise<void> } {
  let stats: HistoryStats | null = null;
  let mods: ModInfo[] = [];

  // Every session goes the way one deleted session goes (history.deleteAll), after a confirmation that says how many
  // there are and where they go; the window then shows a fresh session.
  const sessionsBtn = button('Delete…', async (b) => {
    const n = stats?.sessions ?? 0;
    const days = Number(ctx.config().historyTrashDays);
    const kept = !Number.isFinite(days) || days > 0;
    const one = n === 1;
    const where = kept ? `${one ? 'goes' : 'go'} to the trash, restorable for ${Number.isFinite(days) ? days : 30} days` : `${one ? 'is' : 'are'} removed for good, which cannot be undone`;
    const ok = await ctx.confirm({ title: 'Delete all sessions?', description: `${n} session${one ? '' : 's'} ${where}; a running session is stopped first.`, confirmLabel: 'Delete all sessions', danger: true });
    if (!ok) return;
    b.disabled = true;
    try {
      await ctx.call('history.deleteAll');
      sessionsRow.problem(null);
      sessionsRow.saved();
      await refresh();
    } catch (err) {
      sessionsRow.problem(`Couldn't delete them: ${ctx.cleanError(err)}`);
    } finally {
      b.disabled = !stats?.sessions;
    }
  }, { danger: true, aria: 'Delete all sessions' });
  const sessionsRow = row({ id: 'reset-sessions', title: 'Delete all sessions', desc: 'Moves every session to the trash.', keywords: 'history remove everything clear wipe reset erase all sessions conversations delete' }, sessionsBtn);

  // Every folder in your mods folder goes to the Trash (mods.removeAll)
  const modsBtn = button('Delete…', async (b) => {
    const mine = mods.filter((m) => m.scope === 'user');
    if (!mine.length) return;
    const names = mine.map((m) => m.manifest?.name ?? m.id);
    const listed = names.length > 6 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const one = mine.length === 1;
    const inUse = mine.some((m) => m.inUse?.length);
    const ok = await ctx.confirm({
      title: 'Delete all custom mods?',
      description: `${one ? listed : `Your ${mine.length} mods, ${listed},`} move${one ? 's' : ''} to the Trash and ${one ? 'its' : 'their'} settings and permissions are forgotten${inUse ? '; looks in use go back to Default' : ''}.`,
      confirmLabel: 'Move to Trash',
      danger: true,
    });
    if (!ok) return;
    b.disabled = true;
    try {
      const r = await ctx.call('mods.removeAll');
      mods = r.mods;
      modsRow.problem(null);
      modsRow.saved();
      renderCounts();
    } catch (err) {
      modsRow.problem(`Couldn't delete them: ${ctx.cleanError(err)}`);
      b.disabled = false;
    }
  }, { danger: true, aria: 'Delete all custom mods' });
  const modsRow = row({ id: 'reset-mods', title: 'Delete all custom mods', desc: 'Moves your mods to the Trash.', keywords: 'remove everything clear wipe reset erase uninstall yours user mods folder trash delete all custom mods' }, modsBtn);

  function renderCounts(): void {
    const n = stats?.sessions ?? 0;
    sessionsBtn.disabled = !n;
    sessionsRow.setDesc(n ? `Moves ${n === 1 ? 'one session' : `all ${n} sessions`} to the trash.` : 'Moves every session to the trash.');
    const mine = mods.filter((m) => m.scope === 'user').length;
    modsBtn.disabled = !mine;
    modsRow.setDesc(mine ? `Moves ${mine === 1 ? 'your mod' : `your ${mine} mods`} to the Trash.` : 'Moves your mods to the Trash.');
  }

  async function refresh(): Promise<void> {
    try {
      stats = await ctx.call('history.stats');
      sessionsRow.el.hidden = false;
    } catch (err) {
      stats = null;
      sessionsRow.el.hidden = ctx.isUnknown(err);
    }
    try {
      mods = await ctx.call('mods.list');
      modsRow.el.hidden = false;
    } catch (err) {
      mods = [];
      modsRow.el.hidden = ctx.isUnknown(err);
    }
    renderCounts();
  }
  onPush('mods:changed', (list) => {
    if (!Array.isArray(list)) return;
    mods = list;
    renderCounts();
  });

  const c = card('Reset', sessionsRow, modsRow, ...resetRows(ctx));
  c.classList.add('sp-danger-card');
  return { card: c, load: refresh };
}
