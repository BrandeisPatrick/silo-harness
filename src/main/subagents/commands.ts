// The user's side: /spawn, /merge, /sessions, /send and /rename, on the session on screen.

import type { App, Command } from '../app';
import type { CommandResult } from '../../shared/types';
import { modeWords } from '../permissions';
import { agentsIn, modelWords, notesText, prepareAgent, whyNoAgentWorktree } from './agents';
import { SubagentError, type Relation } from './directory';
import { needsWord, workerMode } from './mode';
import type { Subagents } from './service';
import { TIERS, type Tier } from './names';
import type { Session } from '../sessions';

/** A sidebar title from the first words of a task. */
export function titleFromTask(task: string): string {
  const words = task.replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ');
  const t = words.length > 48 ? `${words.slice(0, 47).trimEnd()}…` : words;
  return t.replace(/[\s.,;:!?]+$/, '') || 'Sub-session';
}

/** The first sentence of an agent's description, on one line */
function firstSentence(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  const s = /^.*?[.!?](?=\s|$)/.exec(one)?.[0] ?? one;
  return s.length > 140 ? `${s.slice(0, 139).trimEnd()}…` : s;
}

function refused(err: unknown): CommandResult {
  if (err instanceof SubagentError) return { error: err.message };
  throw err;
}

/** The agent a "/agent <name> <task>" names (names may hold spaces: the longest that fits wins), and the task */
export function splitAgentArgs(args: string, names: string[]): { name: string; task: string } {
  const text = args.trim().replace(/^@(?:agent-)?/, '');
  const lower = text.toLowerCase();
  const hit = [...names].sort((a, b) => b.length - a.length).find((n) => lower.startsWith(n.toLowerCase()) && /^(?:[\s:]|$)/.test(text.slice(n.length)));
  const name = hit ?? text.split(/[\s:]/)[0];
  return { name, task: text.slice(name.length).replace(/^[\s:]+/, '') };
}

export function subagentCommands(app: App, svc: Subagents): Command[] {
  const dir = svc.directory;
  return [
    {
      name: 'spawn',
      description: 'Start a sub-session with this task',
      source: 'app',
      argsHint: '<task>',
      run: (args, { sessionId }) => {
        const task = args.trim();
        if (!task) return { error: 'Usage: /spawn <task>' };
        try {
          const meta = svc.spawn(sessionId, { title: titleFromTask(task), prompt: task });
          return { notice: `Started sub-session "${meta.title}". It reports back here.` };
        } catch (err) {
          return refused(err);
        }
      },
    },
    {
      name: 'agent',
      description: 'Start a custom agent on a task, or list them',
      source: 'app',
      argsHint: '[name] [task]',
      run: async (args, { sessionId }) => {
        const cwd = dir.cwdOf(sessionId);
        const agents = agentsIn(app, cwd);
        if (!args.trim()) {
          if (!agents.length) return { notice: 'No custom agents here. One is a Markdown file in .claude/agents (Settings → Agents).' };
          return { notice: `${agents.length} agent${agents.length === 1 ? '' : 's'}. Start one with /agent <name> <task>:\n${agents.map((a) => (a.description ? `${a.name}: ${firstSentence(a.description)}` : a.name)).join('\n')}` };
        }
        const { name, task } = splitAgentArgs(args, agents.map((a) => a.name));
        try {
          svc.checkSpawn(sessionId);
          const as = await prepareAgent(app, sessionId, cwd, name);
          if (!task) return { error: `Usage: /agent ${as.agent.name} <task>` };
          const why = as.worktree ? await whyNoAgentWorktree(as, cwd) : null;
          if (why) return { error: why };
          // No card here: a file that is not the user's own may ask for a tighter mode, not for a looser one
          const works = workerMode(app, sessionId, { file: as.mode });
          const mode = needsWord(works) ? works.usual : works.mode;
          if (mode !== works.mode) as.notes.push(`its mode is ${modeWords(mode).name}, since only your own agent files may ask for a looser one (${modeWords(works.mode).name})`);
          const input = { title: titleFromTask(task), prompt: task, as, mode };
          const { title } = as.worktree ? (await svc.spawnInWorktree(sessionId, input)).meta : svc.spawn(sessionId, input);
          return { notice: `Started "${title}" as ${as.agent.name}, on ${modelWords(as.model)}${mode === app.configFor(sessionId).permissionMode ? '' : `, in ${modeWords(mode).name}`}. It reports back here.${notesText(as.notes)}` };
        } catch (err) {
          return { error: (err as Error).message };
        }
      },
    },
    {
      name: 'merge',
      description: 'Merge a finished sub-session or fork into this session',
      source: 'app',
      argsHint: '[title or id]',
      run: async (args, { sessionId }) => {
        try {
          const ref = args.trim();
          let src: Session;
          if (ref) src = dir.resolve(ref, { among: [...dir.children(sessionId), ...dir.forks(sessionId)], from: sessionId, what: 'sub-session or fork of this session' });
          else {
            const ready = svc.mergeable(sessionId);
            if (!ready.length) {
              const running = [...dir.children(sessionId), ...dir.forks(sessionId)].filter((s) => !s.mergedInto).length;
              return { notice: running ? 'Nothing to merge yet: its sub-sessions and forks are still running.' : 'Nothing to merge.' };
            }
            if (ready.length > 1) return { notice: `${ready.length} sessions can be merged; name one with /merge <title or id>:\n${ready.map((s) => `${s.id}  "${s.title}"  ${dir.relation(sessionId, s)}`).join('\n')}` };
            src = ready[0];
          }
          const r = await svc.mergeFull(sessionId, src.id);
          if (!r.ok) return { error: r.error };
          return { notice: `Merged "${r.title}" into this session.` };
        } catch (err) {
          return refused(err);
        }
      },
    },
    {
      name: 'sessions',
      description: 'List related sessions, or find one by name',
      source: 'app',
      argsHint: '[name]',
      run: (args, { sessionId }) => {
        try {
          if (args.trim()) return { notice: dir.searchText(sessionId, args) };
          const rel = dir.related(sessionId);
          const rows: string[] = [];
          const add = (id: string, r: Relation) => {
            const s = dir.resolve(id);
            rows.push(dir.line(sessionId, s, r));
          };
          if (rel.parent) add(rel.parent.id, 'parent');
          for (const c of rel.children) add(c.id, 'sub-session');
          for (const f of rel.forks) add(f.id, 'fork');
          if (!rows.length) return { notice: 'No related sessions. Start one with /spawn <task>.' };
          return { notice: `${rows.length} related session${rows.length === 1 ? '' : 's'}:\n${rows.join('\n')}` };
        } catch (err) {
          return refused(err);
        }
      },
    },
    {
      name: 'send',
      description: 'Send a message to another session',
      source: 'app',
      argsHint: '<name or id>: <message>',
      run: (args, { sessionId }) => {
        const text = args.trim();
        const usage = { error: 'Usage: /send <name or id>: <message>' };
        if (!text.includes(':')) return usage;
        // A name may hold a colon itself ("Plan: v2: hello"): each colon is tried, and the split whose name matches
        // best wins (an exact name over the start of one); at the same tier, the longer name.
        let best: { target: Session; tier: Tier; message: string } | null = null;
        let firstErr: unknown = null;
        for (let i = text.indexOf(':'); i >= 0; i = text.indexOf(':', i + 1)) {
          const ref = text.slice(0, i).trim();
          if (!ref) continue;
          try {
            const { session, tier } = dir.find(ref, { from: sessionId });
            if (!best || TIERS.indexOf(tier) <= TIERS.indexOf(best.tier)) best = { target: session, tier, message: text.slice(i + 1).trim() };
          } catch (err) {
            firstErr ??= err;
          }
        }
        if (!best) return firstErr ? refused(firstErr) : usage;
        const { target, message } = best;
        if (!message) return usage;
        if (target.id === sessionId) return { error: 'That is this session.' };
        const r = svc.messages.message(sessionId, target.id, message, { byUser: true });
        if (!r.ok) return { error: r.error ?? 'The message could not be delivered.' };
        return { notice: `Sent to "${target.title}"${r.held ? ', held until its plan is decided' : r.queued ? ', queued after its current run' : ''}.` };
      },
    },
    {
      name: 'rename',
      description: 'Rename this session',
      source: 'app',
      argsHint: '[new name]',
      run: (args, { sessionId }) => {
        // Without a name: the title in the top bar becomes editable, as a click on it does
        if (!args.trim()) return { editTitle: true };
        try {
          const { session, namesakes } = dir.rename(sessionId, args);
          const warn = dir.namesakeWarning(namesakes);
          return { notice: `Renamed this session to "${session.title}".${warn ? ` ${warn}` : ''}` };
        } catch (err) {
          return refused(err);
        }
      },
    },
  ];
}
