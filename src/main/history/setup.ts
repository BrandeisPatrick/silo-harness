import type { App } from '../app';
import type { HistoryService } from '../app';
import { createHistory } from './service';
import { sessionReport } from './report';

// Feature: History. Called once from index.ts after the core is up, before anything runs: it recovers sessions
// a crash cut short, then logs every session's history, keeps deleted sessions in the trash, and serves search
// and export (see history/service.ts).
export function setupHistory(app: App): void {
  createHistory(app);
}

// /report: a numbers-only report of the session on screen (history/report.ts), read from its history log, as a card in
// the window. It answers locally and is never sent to the model; scripts/session-report.js prints the same report for
// a log file outside the app.

export const NO_REPORT = 'No history for this session yet.';

export function setupReport(app: App): void {
  app.commands.register({
    name: 'report',
    description: "Where this session's time went, numbers only (safe to share)",
    source: 'app',
    run: (_args, { sessionId }) => {
      const history = app.service<HistoryService>('history');
      const records = sessionId && history ? history.read(sessionId) : [];
      if (!records.length) return { notice: NO_REPORT };
      return { card: sessionReport(records, { now: Date.now() }) };
    },
  });
}
