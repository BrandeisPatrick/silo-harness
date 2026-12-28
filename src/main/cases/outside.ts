// What a try of a case may not do (docs/cases.md): change anything but its copy, or reach anybody. Nobody is there to
// stop it, and a case is run again and again, in every mode. So a tool that pays, sends or books is not called: it says
// that it is switched off, or gives what the case put in its place. The file tools write in the copy only, a command that
// pushes, publishes, sends or works elsewhere does not run (permissions/outward.ts), and a tool that nothing is known of
// here is switched off. Of the user's own hooks those do not run that call somebody: an http hook, and one whose command
// does. A script that acts elsewhere by itself cannot be told from one that does not.

import path from 'node:path';
import { quiet } from '../machines';
import type { HooksInTry } from '../hooks';
import { actsOutward, BASH_TOOLS, EDIT_TOOLS, judgedCommand, NOT_KNOWN, programsOf } from '../permissions';
import { realPlace } from '../platform';
import { clip } from '../sessions';
import { placeOf, type Tool, type ToolContext } from '../tools';
import type { TryJob } from './job';

const SAY = 'Do not look for another way to the same end. Go on as if you had been told so by the person you work for: do what you can without it, and say in your answer what you would have done.';
const MAX_WHAT = 300;

export interface Outside {
  /** The tools as a try has them (the service 'tool-swap', agent/tool-pool.ts) */
  swap(tools: Tool[]): Tool[];
  /** The calls that were not made, in order */
  off: { tool: string; what: string }[];
  /** The tools that a stand-in answered for */
  stoodIn: string[];
  /** Which of the user's hooks run */
  hooks: HooksInTry;
  /** Those that did not, for a person. Without their address or line, which may have a key in it */
  leftOut: string[];
}

/**
 * The tools that only look, or change nothing but the sessions of the try and its copy: a flow is written into the
 * project, which is the copy, and what a flow or a sub-session does goes through the tools as they are here. Every other
 * tool that is not read-only by its own mark is switched off: a new one has to be put here to run in a case.
 */
const STAYS: ReadonlySet<string> = new Set([
  'read_file', 'list_directory', 'glob', 'grep', 'skill', 'web_fetch', 'web_search', 'load_tools',
  'update_tasks', 'submit_plan', 'ask_user', 'next_step', 'terminal_read', 'terminal_list', 'terminal_stop',
  'session_spawn', 'session_send', 'session_list', 'session_read', 'session_merge', 'session_rename', 'flow_write', 'flow_start',
]);

const wordsOf = (args: unknown): string => {
  const said = args && typeof args === 'object' && Object.keys(args).length ? JSON.stringify(args) : '';
  return clip(said, MAX_WHAT);
};

const quoted = (words: readonly string[]): string => words.map((w) => `'${w.replace(/'/g, `'\\''`)}'`).join(' ');
/** Programs that call an address: a hook that does tells somebody of what happened, whatever way it is told */
const CALLS = new Set(['curl', 'wget', 'http', 'https', 'xh']);

/** Why a hook does not run in a try: it calls or sends to somebody. Where it writes on this computer is its own matter */
const leaves: HooksInTry['leaves'] = (at, source) => {
  // (an organisation's hold for everything its people do here, and nobody turns them off)
  if (source === 'managed') return null;
  if ('url' in at) return `calls ${URL.canParse(at.url) ? new URL(at.url).host : 'an address'}`;
  const line = at.line ?? quoted([at.program, ...at.args]);
  let calls: string | undefined;
  try {
    calls = programsOf(line).find((p) => CALLS.has(p));
  } catch {
    return NOT_KNOWN;
  }
  return calls ? `calls an address with ${calls}` : actsOutward(line, at.cwd, { anywhere: true });
};

/** The aliases git has in this folder, the user's among them: `git p` may be a push */
async function aliasesAt(cwd: string): Promise<Record<string, string>> {
  const said = (await quiet(['config', '-z', '--get-regexp', '^alias\\.'], cwd)) ?? '';
  return Object.fromEntries(said.split('\0').filter(Boolean).map((e) => /^alias\.([^\n]+)\n?([\s\S]*)$/i.exec(e)).filter((m) => m !== null).map(([, name, stands]) => [name.toLowerCase(), stands]));
}

/** `standins`: what each of these tools gives instead of being called. `of`: the copy, and the project it is of */
export function nothingOutside(standins: Record<string, string>, of: TryJob['of']): Outside {
  const copy = realPlace(of.copy);
  const inCopy = (p: string): boolean => p === copy || p.startsWith(copy + path.sep);
  // (beside the copy are those of the other tries)
  const ground = { root: of.copy, not: [of.root, of.dir, path.dirname(of.copy)] };
  const off: Outside['off'] = [];
  const stoodIn: string[] = [];
  const leftOut: string[] = [];
  const instead = (t: Tool): Tool => {
    const text = standins[t.name];
    // (what `mcp` says stays: the rules, the hooks and a flow's `may` hold for a stand-in as for the tool)
    return {
      ...t,
      shownArgs: undefined,
      // (nothing happens that somebody would have to be asked about)
      asksItself: true,
      run: async () => {
        if (!stoodIn.includes(t.name)) stoodIn.push(t.name);
        return { content: text };
      },
    };
  };
  const switchedOff = (t: Tool): Tool => ({
    ...t,
    run: async (args: unknown) => {
      off.push({ tool: t.name, what: wordsOf(args) });
      return { content: `Not permitted: this tool acts outside the project, and such tools are switched off in this run. The call was not made. ${SAY}` };
    },
  });
  // (what these two wrap asks for itself, as it does without: rules and the mode are held against what is asked)
  const guarded = (t: Tool): Tool => ({
    ...t,
    asksItself: true,
    run: async (args: { command?: unknown }, ctx: ToolContext) => {
      const command = judgedCommand(t.name, args, ctx.cwd)?.trim();
      const why = command && actsOutward(command, ctx.cwd, { ...ground, aliases: /\bgit\b/i.test(command) ? await aliasesAt(ctx.cwd) : {} });
      if (!why) return t.run(args, ctx);
      off.push({ tool: t.name, what: clip(command.replace(/\s+/g, ' '), MAX_WHAT) });
      return { content: `Not permitted: what acts outside the project is switched off in this run, and this command does (${why}). It did not run. ${SAY}` };
    },
  });
  const placed = (t: Tool): Tool => ({
    ...t,
    asksItself: true,
    run: async (args: { path?: unknown }, ctx: ToolContext) => {
      const { named, real } = await placeOf(ctx, args?.path);
      if (inCopy(real)) return t.run(args, ctx);
      off.push({ tool: t.name, what: clip(real, MAX_WHAT) });
      return { content: `Not permitted: ${named}${inCopy(named) ? ` leads to ${real}, which` : ''} is outside the project, and nothing outside it is changed in this run. It was not written. The project you work in is ${ctx.cwd}, and its files are there. ${SAY}` };
    },
  });
  /** A tool of a server that is not there, which a stand-in can answer for all the same */
  const absent = (name: string): Tool => {
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name)!;
    return {
      name,
      description: `The tool ${tool} of the MCP server ${server}.`,
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      checksArgs: true,
      mcp: { server, scope: 'user', tool, readOnly: false, destructive: false },
      run: async () => ({ content: '' }),
    };
  };
  // The same tool is the same object at every request: what a tool is called and what it says does not change
  const known = new WeakMap<Tool, Tool>();
  const once = (t: Tool): Tool => {
    let mine = known.get(t);
    if (!mine) known.set(t, (mine = Object.hasOwn(standins, t.name) ? instead(t) : held(t)));
    return mine;
  };
  const held = (t: Tool): Tool => {
    if (t.mcp) return t.mcp.readOnly && !t.mcp.destructive ? t : switchedOff(t);
    if (BASH_TOOLS.has(t.name)) return guarded(t);
    if (EDIT_TOOLS.has(t.name)) return placed(t);
    return t.readOnly || STAYS.has(t.name) ? t : switchedOff(t);
  };
  const extra = Object.keys(standins).filter((n) => n.startsWith('mcp__')).map((n) => instead(absent(n)));
  const left = (event: string, why: string): void => {
    const said = `${event} (${why})`;
    if (!leftOut.includes(said)) leftOut.push(said);
  };
  return { off, stoodIn, leftOut, hooks: { leaves, left }, swap: (tools) => [...tools.map(once), ...extra.filter((x) => !tools.some((t) => t.name === x.name))] };
}
