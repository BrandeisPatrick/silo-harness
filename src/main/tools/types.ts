import type { AppConfig, ApprovalItem, ArtifactInfo, BlockKind, FileChange, PermissionMode, PlanInfo, QuestionAnswer, SandboxMark, TaskItem, UserQuestion } from '../../shared/types';
import type { FlowChangeCard } from '../../shared/flows';
import type { ArtifactInput } from '../outputs';
import type { RepoProgram } from '../permissions';
import type { BrowserController } from '../browser';
import type { BrowserCard, Site } from '../browser';
import type { Skill } from '../workspace';
import type { LiveRun } from './running';
import type { TerminalManager } from './terminal-manager';
import type { App } from '../app';
import type { GroupId } from './groups';
import type OpenAI from 'openai';
import { GROUP_OF } from './groups';

/** One card for several calls (ApproveOptions.together): what it says, and the detail each other call asks with, by its id */
export interface OneCard {
  detail: string;
  list: ApprovalItem[];
  calls: Record<string, string>;
}

/** Options for ToolContext.approve. */
export interface ApproveOptions {
  /**
   * A tool's own question rather than one of the built-in kinds (command, edit, MCP call): refused in plan mode (unless readOnly or userOnly),
   * asked in ask, acceptEdits and auto (unless autoRuns), run without asking in bypass (unless alwaysAsk). The card has only Allow and Deny.
   */
  custom?: boolean;
  /** With custom: ask even in bypass mode */
  alwaysAsk?: boolean;
  /** With custom: only the user's answer on this very card counts. It asks in every mode, plan mode included, and no hook's allow stands in for it */
  userOnly?: boolean;
  /** With custom: the tool only reads (session_read), so Plan mode asks as the others do instead of refusing */
  readOnly?: boolean;
  /**
   * With custom: Auto mode runs it with no card while its check is at work, since the check looks at everything that
   * comes of it (a sub-session's own calls). An ask rule for the tool still asks.
   */
  autoRuns?: boolean;
  /**
   * With custom: `silo run` goes on without the card, also in Plan mode. For what can do no more than the run itself may:
   * a sub-session in a mode no looser than the run's, whose own calls are each decided. An ask rule for the tool still refuses it.
   */
  unattendedRuns?: boolean;
  /**
   * With custom: the card asks for other calls of the reply too, which would ask the same way (ToolContext.others). A
   * person's answer on it holds for each of them that then asks with exactly the detail given here.
   */
  together?: OneCard;
  /**
   * With custom: a flow that changed. The window draws it with what is different first; the detail says the same as text.
   */
  flow?: FlowChangeCard;
  /**
   * With custom: what the card's "for this session" answer allows (e.g. `session_send:<target id>`). The card then
   * offers `sessionLabel` next to Allow once, and a later call with the same key runs without asking for the rest of
   * the session. Never saved as a project rule.
   */
  sessionKey?: string;
  /** The card's wording for that answer: 'Allow messages to "Deploy fix" for this session' */
  sessionLabel?: string;
  /**
   * A browser tool's card, after the browser policy decided it asks (so it is asked in every mode it reaches the rules
   * in): the site card has the wider answers "Allow <site> for this session" and "Always allow <site>", the others
   * Allow and Deny only.
   */
  browser?: BrowserApproval;
  /** bash with outside: true: the rules decide as with the sandbox off (Auto mode: the check, then a run outside) */
  outside?: boolean;
  /**
   * bash, after a sandboxed run hit the sandbox's walls (permissions/sandbox.ts detectBlock): its kind and the line that showed
   * it. Auto mode's check decides on a run outside (a card while it is paused or cannot run), told it ran once and the
   * kind in fixed words, never the line (the command's own output); a card may show the line.
   */
  sandboxBlock?: { kind: BlockKind; line: string };
  /** bash and terminal_run: the programs the command would start because the repository names them (permissions/repo-programs.ts) */
  starts?: RepoProgram[];
  /** What the user should know before they answer, as an amber line on the card: the file is open in Word, 40 places change */
  note?: string;
  /** write_file and edit_file: what the call does to the file (tools/file-change.ts). The card shows it, and the tool writes that or nothing */
  change?: FileChange;
}

/**
 * How an allowed bash call runs in the shell sandbox (ApprovalResult.sandbox): the profile, whether a block is the
 * result (Plan mode's read-only sandbox) or goes on to the check, what the login profile prints on its own, and how
 * to say the profile does not work here.
 */
export interface SandboxPlan {
  profile: { text: string; params: Record<string, string> };
  /** Plan mode: nothing is written; a blocked run is the result, never run again outside */
  readOnly: boolean;
  /** Websites are listed (sandbox.allowSites): one run's way to them (web/site-filter.ts), closed when the run ends */
  pass?(): { env: Record<string, string>; refused(): string[]; close(): void };
  /** The lines the login profile prints in this sandbox with no command (once per session), ignored when looking for a block */
  baseline(): Promise<string[]>;
  /** sandbox-exec refused the profile: the sandbox is off for the rest of the session */
  broken(): void;
}

/** What a browser card is about (ApproveOptions.browser). */
export interface BrowserApproval {
  /** The site the call concerns: the active tab's, or where a navigation goes */
  site: Site;
  card: BrowserCard;
  /** The amber line: "This looks like a sign-in site" */
  note?: string;
  /** Why the policy asks, in its words: the eval guard's ("reads the site's cookies or storage") or a click's ('"Pay now" looks like a purchase') */
  reason?: string;
  /** For a sensitive card: the sign-in page its answer is remembered for (signInPageKey) */
  page?: string;
  /**
   * What Auto mode's safety check is told besides the card (never page text): the kind of call (an act, a read or a
   * navigation, page script), the page's URL and a browser_eval's code.
   */
  check?: { kind: 'read' | 'act' | 'eval'; url: string; code?: string };
}

/** Outcome of asking for permission: denied actions carry the message the model should read. */
export type ApprovalResult = { ok: true; sandbox?: SandboxPlan } | { ok: false; message: string; by?: DeniedBy; notAllowed?: string };

/** Who said no: the user, Auto mode's check, a hook, a deny rule, the mode (or the flow whose step this is), or nobody was there to ask */
export type DeniedBy = 'user' | 'check' | 'hook' | 'rule' | 'mode' | 'unattended';

export interface ToolContext {
  /** The session's folder (the folder the run started in) */
  cwd: string;
  /** The session the call belongs to */
  sessionId: string;
  /** The app's seams (undefined in bare tests that construct an Agent directly) */
  app?: App;
  /** True while the call's session is the one on screen (the built-in browser belongs to that session) */
  foreground(): boolean;
  config: AppConfig;
  mode: PermissionMode;
  browser: BrowserController;
  skills: Skill[];
  /** The skill tool loaded a skill: the run is using it (agent/skill-use.ts) */
  skillLoaded?(skill: Skill): void;
  /** The Terminal pane's shell tabs (terminal_* tools) */
  terminal: TerminalManager;
  /**
   * Ask for permission to run a side-effecting action. `detail` is what the user sees (the command, or a preview
   * of the change); `target` is the absolute file path for write/edit tools so the guard can check it.
   */
  approve(toolName: string, detail: string, target?: string, opts?: ApproveOptions): Promise<ApprovalResult>;
  /** The site keys the user allowed for the rest of this session ("Allow example.com for this session", and "Always") */
  sitesAllowed?(): ReadonlySet<string>;
  /** The sign-in pages (signInPageKey) the user allowed an action on this session: their password field asks no more */
  signInPagesAllowed?(): ReadonlySet<string>;
  /** Call before changing a file, with what it is about to hold, so the change can be shown, reverted and rewound */
  beforeChange(absPath: string, next: Buffer): void | Promise<void>;
  /** What a card says when what a file of this size holds cannot be kept for Undo; '' when it is */
  lostNote?(absPath: string, size: number): string;
  /** After each tool call. `ran`: hooks ran after it, and what they made of the file it changed (a formatter) counts as its change too */
  afterHooks?(ran: boolean): Promise<void>;
  /** Plan mode: hand the proposed plan to the user */
  submitPlan(title: string, markdown: string): PlanInfo;
  /** create_artifact: store the artifact on the session and show it in the Browser pane */
  saveArtifact(input: ArtifactInput): { info: ArtifactInfo; action: 'created' | 'updated' };
  /** Aborted when the user stops the run; long tool calls (MCP) should give up on it */
  signal?: AbortSignal;
  /** update_tasks: replace the session's task list and show it */
  setTasks(tasks: TaskItem[]): void;
  /** ask_user: show the questions and wait for the answers, one per question (null: the user skipped them) */
  askUser?(questions: UserQuestion[]): Promise<QuestionAnswer[] | null>;
  /**
   * bash: a run of the command begins. What it prints goes to the call's row while it runs, and `leave` lets it go on
   * without the call, when it can. Not there when nobody is to see the output yet: a hook looks at it first.
   */
  live?(leave?: () => void): LiveRun;
  /** The calls of the same tool that come after this one in the reply, with their arguments as the model wrote them */
  others?(): { id: string; args: unknown }[];
}

export interface ToolResult {
  content: string;
  /** bash, once the command ran: its exit code, or why it was stopped or did not start */
  exit?: number | string;
  /** bash: how the call went in the shell sandbox (its row's mark; never sent to the model) */
  sandbox?: SandboxMark;
  /** write_file, edit_file: what was written (its row; never sent to the model) */
  change?: FileChange;
  /** Optional data: URL of an image (PNG) produced by the tool, e.g. a screenshot */
  image?: string;
  /**
   * The call turned out to hold a secret in its arguments (browser_type into a password field): the arguments as the
   * transcript and the PostToolUse hooks get them instead, with the secret hidden.
   */
  hiddenArgs?: Record<string, unknown>;
  /** Nothing was done, since the organisation does not allow it: its own sentence, or a key of the managed file (platform/refusal.ts) */
  notAllowed?: string;
  /**
   * `content` is the start and the end of a longer text. The tool leaves the whole of it in no file: a PostToolUse hook
   * may take something out of it first (agent/tool-run.ts). `keep` writes the file and gives the content that names it;
   * with a reason why not, it writes none and gives the content that says so.
   */
  whole?: { text: string; keep(whyNot?: string): string };
  /** A file the call left on this computer that shows what the result shows (a screenshot): it goes when a hook puts something else in the result's place */
  leaves?: string;
  /** The run ends once this reply's calls are done: the tool handed over what the run was for (a flow's finish_step) */
  last?: true;
}

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema for the arguments object */
  parameters: Record<string, unknown>;
  /** A tool registered through app.tools is offered in plan mode only when it is read-only (it runs without a card then), or `inPlan` */
  readOnly?: boolean;
  /** Not read-only, but offered in plan mode as well: there it does nothing before the user said yes on its card (ApproveOptions.userOnly) */
  inPlan?: boolean;
  /**
   * For a registered tool that is not read-only: its run asks (ToolContext.approve) for whatever needs a yes. Without
   * this mark the app shows a card before each run (agent/tool-run.ts), so a tool that forgets to ask cannot act unseen.
   */
  asksItself?: boolean;
  /** Not essential: left out when the tool set is trimmed for a small context window (see AppConfig.toolSet) */
  optional?: boolean;
  /** Offered only once the session loaded this group (tools/groups.ts), or from the start with AppConfig.toolSet 'all'; an MCP tool's is its server's (mcp:<server>) */
  group?: GroupId;
  /** Offered only to a session whose own tool set (Session.tools) names it, never to the others (a dream's tools) */
  scoped?: boolean;
  /** Its run checks the arguments and words what is wrong with them itself; the agent's check against `parameters` (agent/tool-args.ts) leaves it alone */
  checksArgs?: boolean;
  /** Set for tools an MCP server provides: which server, its own tool name and the annotations the approval rules use. `mod`: a mod's (mods/tools.ts) */
  mcp?: { server: string; scope: 'user' | 'project' | 'plugin'; tool: string; readOnly: boolean; destructive: boolean; mod?: true };
  /**
   * Called before the call is stored or shown: the arguments as the transcript, the tool row and hooks get them when
   * one holds a secret (browser_type's text for a password field), else null. The call itself runs on the real ones.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  shownArgs?(args: any, ctx: ToolContext): Promise<Record<string, unknown> | null>;
  /** write_file, edit_file: what the call would do to the file now, for a card that a rule or a hook asks for before it runs */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  changeOf?(args: any, ctx: ToolContext): Promise<FileChange>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run(args: any, ctx: ToolContext): Promise<ToolResult>;
}

const MAX_OUTPUT = 60_000;

/** "512 B", "4.2 KB", "38 KB", "1.5 MB" */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function truncate(s: string, max = MAX_OUTPUT): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n…[truncated ${s.length - max} more characters]`;
}

/**
 * Cuts the middle out of a long text, keeping its start (`headShare` of `max`) and its end, both on line boundaries,
 * with a one-line marker saying how much was left out. Text within `max` comes back unchanged.
 */
export function truncateMiddle(text: string, max: number, headShare = 0.4): string {
  if (text.length <= max) return text;
  const headBudget = Math.floor(max * headShare);
  const tailBudget = max - headBudget;
  const nl = text.lastIndexOf('\n', headBudget - 1);
  const headEnd = nl > 0 ? nl + 1 : headBudget;
  const from = text.length - tailBudget;
  const next = text.indexOf('\n', from);
  const tailStart = next >= 0 && next < text.length - 1 ? next + 1 : from;
  const left = tailStart - headEnd;
  return `${text.slice(0, headEnd)}${text[headEnd - 1] === '\n' ? '' : '\n'}[… ${left} characters left out …]\n${text.slice(tailStart)}`;
}

export function toSpec(tool: Tool): OpenAI.Chat.Completions.ChatCompletionTool {
  const spec: OpenAI.Chat.Completions.ChatCompletionTool = {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  };
  // A group's tool says so where only the native path looks (groups.ts GROUP_OF): not enumerable, never serialised
  if (tool.group) Object.defineProperty(spec, GROUP_OF, { value: tool.group });
  return spec;
}
