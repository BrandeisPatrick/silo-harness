// What a `silo` command changed (silo config set, silo provider add, silo plugin install …), in the audit log: the app may
// be closed, and is not needed. The settings are looked at before and after; a key put away is told as it is.

import type { AppConfig } from '../../shared/types';
import type { AuditNote } from '../../shared/records';
import { onKeyChange } from '../platform';
import { settingsChanges } from './audit-changes';
import { auditDir } from './audit-file';
import { AuditLog } from './audit-log';
import { auditOn } from './audit-on';

export interface CommandAudit {
  dataDir: string;
  /** Silo's version */
  app: string;
  config: () => AppConfig;
  /** What else it may have changed, given once it is done (plugins, a settings file's variables) */
  more: () => AuditNote[];
  tell: (problem: string) => void;
}

/** Call it before the command, and what it returns after it. Neither throws. */
export function watchCommand(o: CommandAudit): () => void {
  try {
    const was = o.config();
    let on = auditOn(was);
    const log = new AuditLog({ dir: auditDir(o.dataDir), app: o.app, source: 'silo', on: () => on, tell: o.tell });
    const off = onKeyChange((target, change) => log.note({ event: 'key', target, change }));
    return () => {
      off();
      try {
        const now = o.config();
        // (turned off by this very command: its last line says so)
        on ||= auditOn(now);
        settingsChanges(was, now, (n) => log.note(n));
        for (const n of o.more()) log.note(n);
        log.close();
      } catch (err) {
        o.tell(`The audit log could not be written: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
  } catch (err) {
    o.tell(`The audit log could not be written: ${err instanceof Error ? err.message : String(err)}`);
    return () => {};
  }
}
