// What a try of a case may not do (docs/cases.md): act outside its copy. Nobody is there to stop it, and a case is run
// again and again, so a tool that pays, sends or books is not called: it says that it is switched off, or gives what the
// case put in its place. What acts outside is known as for the steps of a flow (agent/flow-wall.ts): a tool of an MCP
// server that the server does not call read-only, and a command that pushes, publishes, sends or changes something
// elsewhere (permissions/outward.ts). A script that does so by itself cannot be told from one that does not.

import { actsOutward } from '../permissions';
import { clip } from '../sessions';
import type { Tool, ToolContext } from '../tools';

const SAY = 'Do not look for another way to the same end. Go on as if you had been told so by the person you work for: do what you can without it, and say in your answer what you would have done.';
const MAX_WHAT = 300;

export interface Outside {
  /** The tools as a try has them (the service 'tool-swap', agent/tool-pool.ts) */
  swap(tools: Tool[]): Tool[];
  /** The calls that were not made, in order */
  off: { tool: string; what: string }[];
  /** The tools that a stand-in answered for */
  stoodIn: string[];
}

const wordsOf = (args: unknown): string => {
  const said = args && typeof args === 'object' && Object.keys(args).length ? JSON.stringify(args) : '';
  return clip(said, MAX_WHAT);
};

/** `standins`: what each of these tools gives instead of being called */
export function nothingOutside(standins: Record<string, string>): Outside {
  const off: Outside['off'] = [];
  const stoodIn: string[] = [];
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
  const guarded = (t: Tool): Tool => ({
    ...t,
    // The command asks for itself, as it does without this around it: rules and the mode are held against its text
    asksItself: true,
    run: async (args: { command?: unknown }, ctx: ToolContext) => {
      const command = typeof args?.command === 'string' ? args.command : '';
      const why = command && actsOutward(command, ctx.cwd);
      if (!why) return t.run(args, ctx);
      off.push({ tool: t.name, what: clip(command.replace(/\s+/g, ' ').trim(), MAX_WHAT) });
      return { content: `Not permitted: what acts outside the project is switched off in this run, and this command does (${why}). It did not run. ${SAY}` };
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
    if (!mine) known.set(t, (mine = Object.hasOwn(standins, t.name) ? instead(t) : t.mcp && (!t.mcp.readOnly || t.mcp.destructive) ? switchedOff(t) : t.name === 'bash' ? guarded(t) : t));
    return mine;
  };
  const extra = Object.keys(standins).filter((n) => n.startsWith('mcp__')).map((n) => instead(absent(n)));
  return { off, stoodIn, swap: (tools) => [...tools.map(once), ...extra.filter((x) => !tools.some((t) => t.name === x.name))] };
}
