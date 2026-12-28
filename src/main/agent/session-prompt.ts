// The system prompt and the context note of one session's agent: which sections, tool groups and tools of its own go into
// the text prompt.ts writes, and what was changed of its parts, read once per run.
import type { AppConfig } from '../../shared/types';
import { allGroupsUpFront, essentialToolsOnly, errorMessage } from '../providers';
import type { McpTools } from '../mcp';
import { lastContextNote, type Session, type SessionStore } from '../sessions';
import type { Skill } from '../workspace';
import type { GroupId, Tool } from '../tools';
import { contextNote, ESSENTIAL_NOTE, joinPrompt, sessionContext, systemPromptParts, type PromptExtra, type PromptParts } from './prompt';
import { resolvePrompt, type ResolvedPrompt } from './prompt-changes';
import { editPart, placeOf } from './prompt-parts';
import type { AgentOptions } from './agent';

export interface SessionPromptHost {
  readonly session: Session;
  readonly store: SessionStore;
  readonly mcp: McpTools | null;
  readonly opts: AgentOptions;
  readonly running: boolean;
  readonly getSkills: (cwd: string) => Skill[];
  ownTools(): string[] | undefined;
  toolsFor(cfg: AppConfig): Tool[];
  loadableGroups(cfg: AppConfig): GroupId[];
}

export class SessionPrompt {
  private atStart: ResolvedPrompt | null = null;

  constructor(private readonly host: SessionPromptHost) {}

  /** A run starts: what is changed of the prompt stays as it is now until the next one, so its requests share their start */
  runStarted(cfg: AppConfig): void {
    this.atStart = resolvePrompt(cfg, this.host.session.agent);
  }

  /** What is changed of the prompt: as the run read it, or as it stands now */
  resolved(cfg: AppConfig): ResolvedPrompt {
    return this.host.running && this.atStart ? this.atStart : resolvePrompt(cfg, this.host.session.agent);
  }

  /** The system prompt in its parts. `skills`: those the run found as it started. */
  parts(cfg: AppConfig, skills = this.host.getSkills(cfg.workingDirectory)): PromptParts {
    const { host } = this;
    // The names of the tools a session with a tool set of its own really has (those it names that exist)
    const own = host.ownTools() ? host.toolsFor(cfg).map((t) => t.name) : undefined;
    // The groups the prompt names as loadable (undefined: every group is offered up front, or none is a group here)
    const groups = own || allGroupsUpFront(cfg) ? undefined : host.loadableGroups(cfg);
    return systemPromptParts(cfg, skills, host.mcp, this.extra(cfg), own, groups, placeOf(host.opts), host.session.agent, this.resolved(cfg).edits);
  }

  text(cfg: AppConfig, skills?: Skill[]): string {
    return joinPrompt(this.parts(cfg, skills));
  }

  /** A text that belongs to the part `id` and goes to the model elsewhere (with a tool group's load), as changed */
  edit(cfg: AppConfig, id: string, text: string): string {
    return editPart(this.resolved(cfg).edits, id, text);
  }

  /**
   * The app's prompt sections: those every session shares, and this session's own (its name, its parent), which go at
   * the end of the prompt so that its start stays the same from session to session.
   */
  private extra(cfg: AppConfig): PromptExtra {
    const { opts, session } = this.host;
    if (!opts.prompt) return { shared: '', session: '' };
    try {
      const base = { cwd: cfg.workingDirectory, mode: cfg.permissionMode, sessionId: session.id };
      const restricted = Boolean(this.host.ownTools());
      const essential = !restricted && essentialToolsOnly(cfg);
      // A tool group's sections come with its load, not in the system prompt (unless every group is offered up front)
      const groups = allGroupsUpFront(cfg) ? {} : { groups: [] };
      const info = restricted ? { ...base, restricted } : { ...base, essential, ...groups, edit: (id: string, text: string) => this.edit(cfg, id, text) };
      const text = opts.prompt({ ...info, part: 'shared' });
      const own = opts.prompt({ ...info, part: 'session' });
      const shared = essential ? `${text}${text ? '\n\n' : ''}${ESSENTIAL_NOTE}` : text;
      // A prompt function that does not know parts returns everything both times: keep it once
      return { shared, session: own === text ? '' : own };
    } catch (err) {
      console.warn('[agent] a prompt section failed:', errorMessage(err));
      return { shared: '', session: '' };
    }
  }

  /** What this session's context note says now (agent/prompt.ts sessionContext). */
  contextState(cfg: AppConfig): string {
    return sessionContext(cfg, this.extra(cfg), Boolean(this.host.ownTools()));
  }

  /**
   * Before a model call: appends a context note when what it says (the mode, folder, date, the session's name and
   * parent) differs from the newest one in the conversation, which is the case on the first call, after a change, and
   * after a compaction or a rewind took the last one away. Earlier notes stay as they are, so the prefix does too.
   */
  addContextNote(cfg: AppConfig): void {
    const { session, store } = this.host;
    const note = contextNote(this.contextState(cfg), lastContextNote(session.messages));
    if (note) store.append(session, { role: 'user', content: note });
  }
}
