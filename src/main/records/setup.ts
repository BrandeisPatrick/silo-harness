// Feature: records. What a business can keep beside the conversations (docs/records.md): the audit log, the usage totals, how
// long things are kept, and what is sent to a telemetry server of yours.

import fs from 'node:fs';
import path from 'node:path';
import type { AnsweredFrom, AuditNote, AuditSource } from '../../shared/records';
import type { App, AuditService } from '../app';
import { follow } from './audit';
import { auditDir } from './audit-file';
import { AuditLog } from './audit-log';
import { auditOn } from './audit-on';
import { applyRetention, keepWithin } from './retention';
import { setupTelemetry } from './telemetry';
import { countUsage } from './usage';
import { type ChooseUsage, exportUsage } from './usage-export';

const versionIn = (appRoot: string): string => {
  try {
    return String((JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8')) as { version?: unknown }).version ?? '');
  } catch {
    return '';
  }
};

export interface AuditOptions {
  source: AuditSource;
  /** The run's name, for one that has one (`silo run`) */
  run?: string;
  /** The project whose copy it works in: the usage counts for it, and the log names it */
  project?: string;
  /** A file that gets this app's lines too (`silo run --audit <file>`) */
  copy?: string;
  /** Where an export of the usage goes; else the save dialog asks */
  chooseUsage?: ChooseUsage;
}

/** Called first of the features: the last to quit, so the ends of the runs a quit stops are in them. */
export function setupRecords(app: App, o: AuditOptions): void {
  setupAudit(app, o);
  exportUsage(app, countUsage(app, o.project), o.chooseUsage);
  setupTelemetry(app, versionIn(app.appRoot), o.source);
  if (o.source === 'app') keepWithin(app);
}

/** Without the window: once its parts are there, what is too old to keep goes */
export const tidyRecords = (app: App): void => void applyRetention(app);

/** Where a person sits who signs a flow in this process, when it is not somewhere else that the signature names */
const SIGNS: Record<AuditSource, AnsweredFrom> = { app: 'window', 'silo run': 'command line', 'silo cases': 'case', silo: 'command line', 'silo acp': 'editor' };

export function setupAudit(app: App, o: AuditOptions): AuditService {
  const log = new AuditLog({
    dir: auditDir(app.userData),
    app: versionIn(app.appRoot),
    source: o.source,
    on: () => auditOn(app.config()),
    copy: o.copy,
    tell: (message) => app.runtime.emit(app.runtime.foregroundId(), { type: 'error', kind: 'notice', message }),
  });
  // (a copy is gone when somebody reads this; the source says that it was one)
  const placed = (n: AuditNote): AuditNote => (o.project && n.folder ? { ...n, folder: o.project } : n);
  const service: AuditService = { note: (n) => log.note(placed(n.event === 'flow.sign' ? { ...n, from: n.from ?? SIGNS[o.source] } : n)), noteNow: (n) => log.noteNow(n) };
  app.provide('audit', service);
  const off = follow(app, (n, always) => {
    // What a try takes for agreed, for as long as it lasts, nobody agreed to there
    if (o.source !== 'silo cases' || n.event !== 'trust') log.note(placed(n), always);
  }, o.run);
  app.onQuit(() => {
    off();
    log.close();
  });
  return service;
}
