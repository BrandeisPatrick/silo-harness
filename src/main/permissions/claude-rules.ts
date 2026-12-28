// The rules of Claude Code's own settings files (config/claude-settings.ts), in this app's words. The format is the same;
// the names of some tools are not. A deny or ask rule is read at its strictest: it may cover more here than there, never less.

/** Claude Code's tool → this app's, where a rule names the tool and nothing in it */
const SAME_TOOL: Record<string, string> = {
  Task: 'session_spawn',
  Agent: 'session_spawn',
  Skill: 'skill',
  Grep: 'grep',
  Glob: 'glob',
  LS: 'list_directory',
  TodoWrite: 'update_tasks',
  TodoRead: 'update_tasks',
  ExitPlanMode: 'submit_plan',
  AskUserQuestion: 'ask_user',
};

/** Its tools that take a path: whose rule that is here, and what the tool alone is about ('' : all of it, which no rule here can say) */
const PATH_TOOL: Record<string, { rule: 'Read' | 'Edit'; alone?: string }> = {
  Grep: { rule: 'Read' },
  Glob: { rule: 'Read' },
  LS: { rule: 'Read' },
  NotebookRead: { rule: 'Read', alone: 'Read(*.ipynb)' },
  // (Claude Code edits a notebook with a tool of its own, this app as any other file)
  NotebookEdit: { rule: 'Edit', alone: 'Edit(*.ipynb)' },
  MultiEdit: { rule: 'Edit' },
};

/** Named by a rule with something in brackets: a custom agent, a skill */
const NAMED = new Set(['Task', 'Agent', 'Skill']);

/** Tools of the same name here, and MCP tools, whose rules are written alike */
const ALIKE = /^(Bash|Read|Edit|Write|WebFetch|WebSearch|mcp__.*)$/s;

/** A rule as this app writes it, or why there is none. Whether what comes out is a rule at all is parseRule's to say. */
export function fromClaude(text: string): { text: string } | { error: string } {
  const m = /^([A-Za-z][A-Za-z0-9_.*-]*)(?:\((.*)\))?$/s.exec(text);
  if (!m || ALIKE.test(m[1])) return { text };
  const [, tool, given] = m;
  // (a tool with nothing left out of it: Grep(*) is Grep)
  const spec = given?.trim() === '*' ? undefined : given;
  if (spec === undefined) {
    const alone = PATH_TOOL[tool]?.alone ?? SAME_TOOL[tool];
    if (alone) return { text: alone };
  } else if (NAMED.has(tool)) return { text: `${SAME_TOOL[tool]}(${spec})` };
  else if (PATH_TOOL[tool]) return { text: `${PATH_TOOL[tool].rule}(${spec})` };
  // (one of this app's own by name: a file written for both)
  if (/^[a-z][a-z0-9_]*$/.test(tool)) return { text };
  return { error: tool === 'MultiEdit' ? 'Silo has no tool of that name; write Edit' : `Silo has no tool ${tool}, so there is nothing to forbid` };
}
