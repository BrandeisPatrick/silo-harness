// Export of one session: a readable Markdown transcript, the stored session object (JSON), or the raw log (JSONL).

import type { Msg, Session } from '../sessions';
import { displayText, pairToolResults, planForCall, type StoredToolCall, WRITTEN_AT } from '../sessions';
import { isCompactPreamble, isContextNote } from '../sessions';
import { LOAD_TOOLS } from '../tools';

export type ExportFormat = 'markdown' | 'json' | 'jsonl';

/** Tool results longer than this are cut in the Markdown transcript (the JSON and the log keep them whole). */
const RESULT_CHARS = 4000;
const ARGS_CHARS = 2000;

/** A fence that does not occur in the text, so a result containing ``` cannot break out of its block. */
function fence(text: string, lang = ''): string {
  let ticks = '```';
  while (text.includes(ticks)) ticks += '`';
  return `${ticks}${lang}\n${text}\n${ticks}`;
}

function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

function imageCount(content: unknown): number {
  return Array.isArray(content) ? content.filter((p) => p && typeof p === 'object' && 'image_url' in p).length : 0;
}

function prettyArgs(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

const when = (ms: unknown): string => (typeof ms === 'number' && ms > 0 ? `${new Date(ms).toISOString().replace('T', ' ').slice(0, 16)} UTC` : '');

/** A question card the user answered or skipped: each question with its answer; null for anything else */
function questionMarkdown(rawArgs: string, result: string, at: unknown): string | null {
  const skipped = result.startsWith('The user skipped');
  if (!skipped && !result.startsWith('The user answered')) return null;
  let questions: { question?: unknown; header?: unknown }[] = [];
  try {
    questions = (JSON.parse(rawArgs) as { questions?: typeof questions }).questions ?? [];
  } catch {
    /* shown as a plain tool call */
  }
  if (!Array.isArray(questions) || !questions.length) return null;
  const said = result.split('\n');
  const answer = (header: unknown): string => {
    const head = `- ${String(header ?? '').trim()}: `;
    return said.find((l) => l.startsWith(head))?.slice(head.length) ?? '(no answer)';
  };
  const time = when(at);
  return `### ${questions.length === 1 ? 'Question' : 'Questions'} (${skipped ? 'skipped' : `answered${time ? ` ${time}` : ''}`})\n\n${questions.map((q) => `> ${String(q.question || q.header)}\n\n${skipped ? 'Skipped' : answer(q.header)}`).join('\n\n')}\n`;
}

function messagesMarkdown(s: Session, messages: Msg[], out: string[]): void {
  const results = new Map<StoredToolCall, string>();
  const times = new Map<StoredToolCall, unknown>();
  for (const [call, m] of pairToolResults(messages)) {
    results.set(call, typeof m.content === 'string' ? m.content : JSON.stringify(m.content));
    times.set(call, (m as unknown as Record<string, unknown>)[WRITTEN_AT]);
  }
  for (const m of messages) {
    if (m.role === 'user') {
      if (isCompactPreamble(m) || isContextNote(m)) continue;
      const text = displayText(m.content).trim();
      const images = imageCount(m.content);
      if (!text && !images) continue;
      const parts = [text, ...Array.from({ length: images }, () => '[image]')].filter(Boolean);
      out.push(`## User\n\n${parts.join('\n\n')}\n`);
    } else if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content.trim() : '';
      if (text) out.push(`## Assistant\n\n${text}\n`);
      for (const call of m.tool_calls ?? []) {
        if (call.type !== 'function') continue;
        const name = call.function.name;
        if (name === LOAD_TOOLS) continue; // internal, as in the transcript
        if (name === 'submit_plan') {
          const plan = planForCall(s, call.function.arguments);
          if (plan) {
            const status = [plan.status === 'rejected' ? 'sent back' : plan.status, when(plan.decidedAt)].filter(Boolean).join(' ');
            out.push(`### Plan: ${plan.title}${plan.id ? ` (${status}${plan.proposed ? ', as the user changed it' : ''})` : ''}\n\n${plan.markdown}\n`);
            continue;
          }
        }
        const answered = name === 'ask_user' ? questionMarkdown(call.function.arguments, results.get(call) ?? '', times.get(call)) : null;
        if (answered) {
          out.push(answered);
          continue;
        }
        const result = results.get(call) ?? '(no result)';
        out.push(`### Tool: ${name}\n\n${fence(cut(prettyArgs(call.function.arguments), ARGS_CHARS), 'json')}\n\nResult:\n\n${fence(cut(result, RESULT_CHARS))}\n`);
      }
    }
  }
}

/** A readable transcript: header, then the folded messages and a divider for each compaction, then the live messages. */
export function sessionMarkdown(s: Session, info: { model?: string } = {}): string {
  const out: string[] = [`# ${s.title || 'Session'}\n`];
  const head = [`- Date: ${when(s.createdAt)}`];
  if (s.cwd) head.push(`- Folder: ${s.cwd}`);
  if (info.model) head.push(`- Model: ${info.model}`);
  head.push(`- Session: ${s.id}`);
  out.push(head.join('\n') + '\n');
  for (const c of s.compactions ?? []) {
    messagesMarkdown(s, c.folded ?? [], out);
    out.push(`---\n\n**Context compacted** (${c.reason}, ${c.messages} messages folded)\n\n${c.summary.trim()}\n\n---\n`);
  }
  messagesMarkdown(s, s.messages, out);
  return out.join('\n');
}
