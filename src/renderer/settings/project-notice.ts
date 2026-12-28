// A project's settings.json is never applied without the user's say-so. Says once that it is waiting, and where to
// review it, the way a project's MCP servers are announced.

import type { SettingsInfo } from '../../shared/settings-info';
import { onPush, rpc } from '../rpc.js';

export function setupProjectNotice(say: (text: string, kind: 'notice') => unknown): void {
  const noticed = new Set<string>();
  const notice = (info: SettingsInfo | null | undefined): void => {
    const f = info?.files?.find((x) => x.scope === 'project');
    if (!f || !f.exists || f.trusted || f.error || !f.keys.length) return;
    const key = `${f.path}|${f.changed ? 'changed' : 'new'}|${f.keys.join(',')}`;
    if (noticed.has(key)) return;
    noticed.add(key);
    const env = f.keys.filter((k) => k.startsWith('env.')).length;
    const fields = f.keys.filter((k) => !k.startsWith('env.'));
    const hooks = f.hookCommands?.length ? 'commands to run' : '';
    const plain = fields.filter((k) => !k.startsWith('hooks.') && k !== 'worktrees.setup');
    const sets = [plain.slice(0, 4).join(', ') + (plain.length > 4 ? ` and ${plain.length - 4} more` : ''), hooks, env ? `${env} environment variable${env === 1 ? '' : 's'}` : ''].filter(Boolean).join(', plus ');
    say(
      f.changed
        ? `This project's settings.json changed and is off until you approve it in Settings → Developer → Configuration files.`
        : `This project's settings.json sets ${sets}. It is off until you approve it in Settings → Developer → Configuration files.`,
      'notice',
    );
  };
  onPush('settings:changed', notice);
  void rpc('settings.info')
    .then(notice)
    .catch(() => undefined);
}
