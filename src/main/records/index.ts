// What a business can keep of the agent's work beside the conversations (docs/records.md): the audit log, one line for each
// run, tool call, change of a setting (audit.ts and the files beside it). The entries take setupAudit from setup.ts.
export { appendToLog, auditDir, dayFiles, hashOf, readLog } from './audit-file';
export { hostOf, short, targetOf } from './audit-line';
export { AuditLog } from './audit-log';
export { auditOn } from './audit-on';
export { auditCsv, auditLines, type AuditQuery, auditText } from './audit-print';
export { type CommandAudit, watchCommand } from './command';
export { csvRow } from './csv';
export { KEPT, keepLog, type KeptLog, keptLog, keptLogs, LOG_KEPT } from './kept-logs';
export { mostRuns, sayGone } from './retention';
export { monthCost, monthOf } from './space-cost';
export { firstDay, UsageCounter, usageTotals } from './usage';
export { addUsage, noUsage, readUsage, unreadUsage, usageBy, usageDir } from './usage-file';
export { usageCsv, usageSince } from './usage-print';
export { localDay, moment } from './when';
