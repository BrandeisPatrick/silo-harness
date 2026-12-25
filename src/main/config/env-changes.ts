// The variables a settings.json gives the commands ("env"), as lines of the audit log when one comes or goes: their names
// only. The config does not hold them, so they are read from what the layer says of its files.

import type { AuditNote } from '../../shared/records';
import type { SettingsInfo } from '../../shared/settings-info';
import { SECRET_ENV_NAME } from '../platform';

const names = (info: SettingsInfo, file: string): string[] => info.files.filter((f) => f.path === file && f.applied).flatMap((f) => f.keys.filter((k) => k.startsWith('env.')));

export function envChanges(was: SettingsInfo, now: SettingsInfo): AuditNote[] {
  // (another project's file is no change of anything)
  const both = now.files.map((f) => f.path).filter((p) => was.files.some((f) => f.path === p));
  return both.flatMap((file) => {
    const [a, b] = [names(was, file), names(now, file)];
    const say = (target: string, there: boolean): AuditNote => (SECRET_ENV_NAME.test(target.slice(4)) ? { event: 'key', target, change: there ? 'saved' : 'removed' } : { event: 'setting', target, change: there ? 'added' : 'removed' });
    return [...b.filter((k) => !a.includes(k)).map((k) => say(k, true)), ...a.filter((k) => !b.includes(k)).map((k) => say(k, false))];
  });
}
