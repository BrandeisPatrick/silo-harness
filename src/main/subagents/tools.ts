// The model's side: start sub-sessions, message other sessions, find, list and read them, merge a finished one, and
// rename this session.

import { type App, worktreeState } from '../app';
import type { OneCard, Tool, ToolContext, ToolResult } from '../tools';
import { looser, modeNamed, modeWords } from '../permissions';
import { worktreeInfo } from '../workspace';
import { cardLines, modelWords, notesText, prepareAgent, whyNoAgentWorktree } from './agents';
import { SubagentError } from './directory';
import { PEER_CAP } from './messages';
import { heldNote, modeLine, needsWord, workerMode } from './mode';
import { limitsText, type Subagents } from './service';

async function guarded(fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof SubagentError) return { content: `Error: ${err.message}` };
    throw err;
  }
}

const refuse = (err: Error): never => {
  throw new SubagentError(err.message);
};
const refuseIf = (why: string | null): void => {
  if (why) throw new SubagentError(why);
};

/** After a merged session's report, when its files are on a branch of their own: what is on it and how to get it */
async function branchNote(here: string, there: string): Promise<string> {
  const w = there === here ? null : await worktreeInfo(there).catch(() => null);
  if (!w) return '';
  const commit = w.uncommitted ? ` Commit those there first (git -C ${w.root} …), or they are left out.` : '';
  const merge = w.branch && (w.ahead || w.uncommitted) ? ` To bring its files here: git merge ${w.branch}.` : '';
  return `\n\nIts files are not in this folder: it worked in the git worktree ${w.root}${w.branch ? `, on the branch ${w.branch}` : ''} (${worktreeState(w)}).${commit}${merge}`;
}

/** What session_spawn is for; the limits in force come after it */
const SPAWN_TEXT =
  'Start a sub-session: a separate agent session in the same folder that works on a piece of the job in the background, side by side with this one. Returns at once; the sub-session reports here by itself each time it finishes a turn, so do not wait or poll. ' +
  'The sub-session knows nothing of this conversation: `prompt` is its whole brief. Make it self-contained: the goal, the files or area to work on, what done looks like, and what to report back. ' +
  'Use it for independent pieces of work that can run in parallel, or a side investigation that should not fill this conversation. ' +
  'When pieces that run side by side change the same files, give each `worktree`: true. ';

export function subagentTools(app: App, svc: Subagents): Tool[] {
  const dir = svc.directory;

  /** What a call of session_spawn asks for, checked: its agent, its folder and its mode. Throws when it cannot start. */
  async function wished(call: unknown, ctx: ToolContext) {
    const args = (call ?? {}) as { title?: unknown; prompt?: unknown; worktree?: unknown; agent?: unknown; mode?: unknown };
    const title = String(args.title ?? '').trim();
    const prompt = String(args.prompt ?? '').trim();
    if (!title) throw new SubagentError('give the sub-session a title.');
    if (!prompt) throw new SubagentError('give the sub-session a prompt: its whole, self-contained brief.');
    const name = String(args.agent ?? '').trim();
    const cwd = dir.cwdOf(ctx.sessionId);
    const as = name ? await prepareAgent(app, ctx.sessionId, cwd, name).catch(refuse) : undefined;
    // The call decides when it says so; else the agent's file does
    const worktree = typeof args.worktree === 'boolean' ? args.worktree : !!as?.worktree;
    const here = app.configFor(ctx.sessionId).permissionMode;
    // (a folder and a branch in the user's repository: nothing a run that only looks may make by itself)
    if (worktree && app.unattended && !looser(here, 'ask')) throw new SubagentError(`nobody is here to allow a git worktree, and this run is in the permission mode ${modeWords(here).name}. Start it with worktree: false, to work in this folder.`);
    if (worktree && as?.worktree) refuseIf(await whyNoAgentWorktree(as, cwd));
    else if (worktree) await svc.checkWorktree(ctx.sessionId);
    const mode = modeNamed(args.mode);
    if (args.mode && !mode) throw new SubagentError(`there is no permission mode "${String(args.mode)}".`);
    const works = workerMode(app, ctx.sessionId, { call: mode, file: as?.mode });
    return { title, prompt, as, worktree, works, here, about: [...(as ? cardLines(as) : []), modeLine(works), ...(worktree ? ['In a git worktree of its own'] : [])] };
  }
  type Wished = Awaited<ReturnType<typeof wished>>;
  const detailOf = (w: Wished): string => [`Start sub-session "${w.title}"`, ...w.about, '', w.prompt].join('\n');

  /**
   * The other starts of the reply that the same card asks for: as many as may still start (`room`), without those that
   * cannot, which say so themselves, and without those in a looser mode, each of which the user answers by itself.
   */
  async function alsoAsks(first: Wished, ctx: ToolContext, room: number): Promise<OneCard | undefined> {
    const all = [first];
    const calls: Record<string, string> = {};
    for (const other of ctx.others?.() ?? []) {
      if (all.length >= room) break;
      const w = await wished(other.args, ctx).catch(() => null);
      if (!w || w.works.looserBy) continue;
      all.push(w);
      calls[other.id] = detailOf(w);
    }
    if (all.length < 2) return undefined;
    const list = all.map((w) => ({ title: w.title, about: w.about, text: w.prompt }));
    const detail = [`Start ${all.length} sub-sessions`, ...list.map((w, i) => [`${i + 1}. "${w.title}"`, ...w.about, '', w.text].join('\n'))].join('\n\n');
    return { detail, list, calls };
  }

  const named = (ref: unknown, ctx: ToolContext) => dir.resolve(String(ref ?? ''), { from: ctx.sessionId, byModel: true });
  const spawn: Tool = {
    name: 'session_spawn',
    // Read for each request: the user can change the limits it names while the app runs
    get description() {
      return SPAWN_TEXT + limitsText(svc.limits());
    },
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short title for the sidebar, a few words' },
        prompt: { type: 'string', description: 'The complete, self-contained brief for the sub-session' },
        worktree: { type: 'boolean', description: 'Work in a git worktree of its own instead of this folder: a copy of the last commit on a new branch, which you merge with git afterwards. Commit first what it needs' },
        agent: { type: 'string', description: 'Run it as this custom agent: with its instructions, tools and model. `prompt` is still the whole brief. Agents are Markdown files in .claude/agents: `name`, `description` and, if wanted, `tools`, `model` and `mode` in the frontmatter, then the instructions' },
        mode: { type: 'string', enum: ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'], description: "The permission mode it works in, from the tightest to the loosest. Default: its agent's, else this session's. Ask for a looser one than this session's only when the work needs it: the user decides on a card" },
      },
      required: ['title', 'prompt'],
    },
    inPlan: true,
    run: (args: unknown, ctx: ToolContext) =>
      guarded(async () => {
        // Check the limits first, so the user is never asked about a sub-session that cannot start
        const room = svc.checkSpawn(ctx.sessionId);
        const start = await wished(args, ctx);
        const { title, prompt, as, worktree, works, here } = start;
        const mode = works.mode;
        // In Plan mode, and for a looser mode the user never wrote down, this card is the only yes there is. Auto mode
        // starts one by itself, but shows a looser one whoever asked: an agent can write a file into the agents folder too.
        const together = works.looserBy ? undefined : await alsoAsks(start, ctx, room);
        const ok = await ctx.approve('session_spawn', detailOf(start), undefined, { custom: true, autoRuns: !works.looserBy, userOnly: here === 'plan' || needsWord(works), unattendedRuns: true, ...(together ? { together } : {}) });
        if (!ok.ok) return { content: `Not started: ${ok.message}` };
        const input = { title, prompt, as, mode };
        const { meta, made } = await svc.start(ctx.sessionId, input, { worktree, signal: ctx.signal });
        const who = as ? ` as the agent "${as.agent.name}", on ${modelWords(as.model)}` : '';
        const how = mode === here && mode !== 'plan' ? '' : ` It works in the permission mode ${modeWords(mode).name}: ${modeWords(mode).description.toLowerCase()}.`;
        const where = made ? ` It works in the git worktree ${made.root}, on the new branch ${made.branch}.${made.uncommitted ? ` ${made.uncommitted} changed file${made.uncommitted === 1 ? '' : 's'} in this folder ${made.uncommitted === 1 ? 'is' : 'are'} not committed, so not in it.` : ''}` : '';
        return { content: `Started sub-session "${meta.title}" (id ${meta.id})${who}. It runs in the background and will report here when it finishes a turn; carry on with other work meanwhile.${how}${where}${as ? notesText(as.notes) : ''}${heldNote(works)}` };
      }),
  };

  const send: Tool = {
    name: 'session_send',
    description:
      'Send a message to another session, named by its id or its name (written loosely is fine). It starts a turn there, or waits behind the turn in progress. The receiver sees it as a request from you, not from the user. ' +
      'Use it to answer or steer one of your sub-sessions, to tell your parent session something it needs before you finish, or to ask another session for something. Messages to your parent and your own sub-sessions go without asking; a message to any other session needs the user\'s approval. ' +
      'The receiver answers in its own reply, which does not come back by itself (a sub-session\'s report does): read it later with session_read. Ask it to message you back only when you need the answer delivered. ' +
      `Two sessions that send each other ${PEER_CAP} messages with no message from the user in between are paused until the user writes in either.`,
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'The session id, or its name' },
        message: { type: 'string', description: 'What to say; the receiving session sees who sent it' },
      },
      required: ['to', 'message'],
    },
    run: (args: { to?: unknown; message?: unknown }, ctx: ToolContext) =>
      guarded(async () => {
        const target = named(args?.to, ctx);
        const message = String(args?.message ?? '').trim();
        if (!message) throw new SubagentError('the message is empty.');
        if (target.id === ctx.sessionId) throw new SubagentError('that is this session.');
        const rule = dir.messageRule(ctx.sessionId, target);
        if (rule.kind === 'refuse') return { content: `Not sent: ${rule.message}` };
        if (rule.kind === 'ask') {
          // Words put into a conversation this model was never part of: the user decides, once or for this target
          // (two sessions of one name are told apart by their folders)
          const where = dir.cwdOf(target) === dir.cwdOf(ctx.sessionId) ? '' : `\nFolder: ${dir.folder(target)}`;
          const ok = await ctx.approve('session_send', `Send to session "${target.title}" (${target.id}):${where}\n\n${message}`, undefined, {
            custom: true,
            sessionKey: `session_send:${target.id}`,
            sessionLabel: `Allow messages to "${target.title}" for this session`,
          });
          if (!ok.ok) return { content: `Not sent: ${ok.message}` };
        }
        const r = svc.messages.message(ctx.sessionId, target.id, message);
        if (!r.ok) return { content: `Error: ${r.error ?? 'the message could not be delivered.'}` };
        if (r.paused) {
          return {
            content:
              `Delivered to "${target.title}" (${target.id}): the exchange is paused, so the message waits there and started no run. ` +
              `This session and "${target.title}" sent each other ${PEER_CAP} messages with no message from the user in between; it goes on once the user writes in either session. ` +
              `Do not message "${target.title}" again now: finish your turn, and say in your reply what is still open.`,
          };
        }
        const how = r.held
          ? 'its plan waits for the user, so the message is held until the user decides the plan'
          : r.queued
            ? 'it is busy, so the message waits behind its current step'
            : 'it started a run on it';
        const reply = dir.isChild(ctx.sessionId, target)
          ? 'It is your sub-session, so its report comes back here by itself when it finishes the turn.'
          : dir.relation(ctx.sessionId, target) === 'parent'
            ? 'It is your parent: it answers a question with a message back. If you cannot go on without the answer, end your turn.'
            : `It answers in its own reply, which does not come back here: read it with session_read ${target.id} when you need it. It messages you back only if you asked it to; such a message needs no answer unless it asks something.`;
        return { content: `Delivered to "${target.title}" (${target.id}): ${how}. ${reply}` };
      }),
  };

  const list: Tool = {
    name: 'session_list',
    description:
      'List sessions: id, name, relation, state (running, waiting for the user, idle, merged), folder, last activity and the first line of the last reply. ' +
      'Without a query: the sessions related to this one (parent, sub-sessions, forks), then the most recent others of this project folder. With a query: those whose id or name matches it, best match first; use it to find a session the user names. ' +
      'Sessions of other project folders are not listed: when the user names one, give its name to session_read or session_send.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'A session name (or part of it, or an id) to search for' } } },
    readOnly: true,
    run: (args: { query?: unknown }, ctx: ToolContext) =>
      guarded(() => {
        const query = typeof args?.query === 'string' ? args.query.trim() : '';
        return { content: query ? dir.searchText(ctx.sessionId, query, { byModel: true }) : dir.listText(ctx.sessionId) };
      }),
  };

  const read: Tool = {
    name: 'session_read',
    description:
      'Read the last messages of another session (a sub-session, a fork, the parent, …) as text; tool results are cut short. This is how you look at what a sub-session did in detail. ' +
      "Your parent, your sub-sessions, your parent's other sub-sessions and forks are read without asking; any other session needs the user's approval.",
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The session id, or its name' },
        last: { type: 'number', description: 'How many of its last messages, default 6, at most 30' },
      },
      required: ['id'],
    },
    readOnly: true,
    run: (args: { id?: unknown; last?: unknown }, ctx: ToolContext) =>
      guarded(async () => {
        const target = named(args?.id, ctx);
        const rule = dir.readRule(ctx.sessionId, target);
        // Bypass asks nothing, so it needs nobody there to answer
        if (rule.kind === 'refuse' && ctx.mode !== 'bypass') return { content: `Not read: ${rule.message}` };
        if (rule.kind !== 'free') {
          const ok = await ctx.approve('session_read', `Read session "${target.title}" (${target.id})\nFolder: ${dir.folder(target)}`, undefined, {
            custom: true,
            readOnly: true,
            sessionKey: `session_read:${target.id}`,
            sessionLabel: `Allow reading "${target.title}" for this session`,
          });
          if (!ok.ok) return { content: `Not read: ${ok.message}` };
        }
        return { content: dir.readText(target.id, args?.last === undefined ? 6 : Number(args.last)) };
      }),
  };

  const merge: Tool = {
    name: 'session_merge',
    description:
      'Merge a finished sub-session or fork of this session into this one: a summary of what it did (for a fork: since it split off) comes back as the result, and it is marked merged. Merge one before relying on its result. ' +
      'Only the conversation is merged (this is not a git merge): sessions in the same folder share their files, and for one in a git worktree the result names the branch to merge with git.',
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'The sub-session or fork, by id or name' } }, required: ['id'] },
    run: (args: { id?: unknown }, ctx: ToolContext) =>
      guarded(async () => {
        const ref = String(args?.id ?? '');
        const related = [...dir.children(ctx.sessionId), ...dir.forks(ctx.sessionId)];
        let id: string;
        try {
          id = dir.resolve(ref, { among: related, from: ctx.sessionId }).id;
        } catch {
          id = named(ref, ctx).id; // not related: let the merge say why it is refused
        }
        const r = await svc.mergeFull(ctx.sessionId, id, { viaTool: true, signal: ctx.signal });
        if (!r.ok) return { content: `Error: ${r.error}` };
        return { content: `${r.text ?? ''}${await branchNote(dir.cwdOf(ctx.sessionId), dir.cwdOf(id))}` };
      }),
  };

  const rename: Tool = {
    name: 'session_rename',
    description:
      'Rename this session (only this one), when the user asks to call it something. Generated titles no longer replace the name.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'The new name, a few words' } }, required: ['name'] },
    // Not a change to the project: plan mode offers it too
    readOnly: true,
    run: (args: { name?: unknown }, ctx: ToolContext) =>
      guarded(() => {
        const { session, namesakes } = dir.rename(ctx.sessionId, String(args?.name ?? ''));
        const warn = dir.namesakeWarning(namesakes);
        return { content: `Renamed this session to "${session.title}" (id ${session.id}).${warn ? ` ${warn}` : ' Other sessions can find it by that name.'}` };
      }),
  };

  return [spawn, send, list, read, merge, rename];
}
