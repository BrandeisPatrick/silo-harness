// The merge summary: what a sub-session or fork did, written by the model outside any run (like titles.ts), from the
// plain-text rendering compaction uses (compact.ts). Its request is kept apart from compaction's on purpose: a
// compaction brief is for the same agent to carry on, this one is a report for another session that only needs the outcome.

import type { AppConfig } from '../../shared/types';
import type { Usage } from '../providers';
import { askFor, askText } from '../providers';
import { renderForSummary } from '../sessions';
import type { Msg } from '../sessions';

/** Characters of transcript the summariser sees at most; the middle goes first, since the brief and the outcome sit at the ends. */
export const SUMMARY_INPUT_CHARS = 24_000;
const RESULT_CHARS = 1200;
const ARGS_CHARS = 400;
const TIMEOUT_MS = 120_000;

const SYSTEM = `You write the merge report of a coding-agent session that worked on part of a job for another session. The other session reads only your report, so it must stand on its own. Write Markdown with exactly these short sections:

## Asked
What the session was asked to do, in a sentence or two.

## Done
What it did, briefly, in order.

## Result
What it found, answered or changed. Keep numbers, names, paths, commands and short code or error text verbatim when they matter.

## Files touched
The paths it created or changed, or "None".

## Open
Anything unfinished, unverified, failing or waiting on someone, or "Nothing".

Facts only, no narration, nothing that is not in the transcript. Do not address anyone and add nothing outside these sections.`;

/** The request for one merge report. */
export function mergeRequest(title: string, kind: 'sub-session' | 'fork', messages: Msg[]): Msg[] {
  const transcript = renderForSummary(messages, SUMMARY_INPUT_CHARS, { args: ARGS_CHARS, result: RESULT_CHARS });
  const what = kind === 'fork' ? `This is what the fork "${title}" did after it split off from the other session.` : `This is the whole conversation of the sub-session "${title}".`;
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${what}\n\nTranscript:\n\n${transcript}\n\n---\nWrite the merge report now.` },
  ];
}

/** Cleans a reply into the report: no reasoning blocks, fences or "Here is…" line. */
export function cleanReport(raw: string): string {
  let t = String(raw ?? '')
    .replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')
    .trim();
  const fence = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/.exec(t);
  if (fence) t = fence[1].trim();
  return t.replace(/^(?:here is|here's|below is)[^\n]*\n+/i, '').trim();
}

/** Asks the model set for reports, else the session's, for one. Throws when the call fails or the reply is empty. `onUsage` gets the call's tokens and the config it ran on. */
export async function writeMergeReport(cfg: AppConfig, title: string, kind: 'sub-session' | 'fork', messages: Msg[], onUsage?: (u: Usage, on: AppConfig) => void, stopped?: AbortSignal): Promise<string> {
  const write = async (on: AppConfig, tries?: number): Promise<string> => {
    const late = AbortSignal.timeout(TIMEOUT_MS);
    const raw = await askText(on, mergeRequest(title, kind, messages), { maxTokens: 1200, signal: stopped ? AbortSignal.any([late, stopped]) : late, onUsage: (u) => onUsage?.(u, on), tries });
    const report = cleanReport(raw);
    if (!report) throw new Error('The model returned an empty summary.');
    return report;
  };
  return askFor(cfg, 'report', write, { signal: stopped });
}
