// The skills a run is using, and what follows from it: the permission rules of their `allowed-tools`, which count only
// once the user agreed to them (AppConfig.skillTools; the card's "Always allow what … lists"), and the notes that offer
// a skill with `paths` when the session gets to one of its files. A project's skill, or one the agent wrote itself, can
// therefore ask for tools but never give itself any.

import path from 'node:path';
import { projectFolder } from '../platform';
import type { Msg } from '../sessions';
import { hasSkill, skillCovers, skillNote, type Skill } from '../workspace';

/** What a card offers besides its usual answers: the whole list of a skill in use, one rule of which covers the call */
export interface SkillOffer {
  name: string;
  /** Where the answer is kept (skillKey) */
  key: string;
  tools: string[];
}

type Saved = Record<string, string[]> | undefined;

/** The name a skill's agreed rules are saved under: its file, a worktree's copy counting as the project's own */
export const skillKey = (skill: { path: string }): string => projectFolder(skill.path);

export class SkillUse {
  private active = new Map<string, Skill>();
  /** Offered in results the conversation does not hold yet */
  private told = new Set<string>();

  /** A new run: what the skills of the one before listed holds no longer */
  begin(): void {
    this.active.clear();
    this.told.clear();
  }

  /** The next model call: every note is in the conversation now */
  nextTurn(): void {
    this.told.clear();
  }

  /** /name, or the skill tool */
  loaded(skill: Skill): void {
    this.active.set(skill.path, skill);
  }

  /** The rules of the skills in use that the user agreed to. One the skill no longer lists does not count. */
  rules(saved: Saved): string[] {
    return [...this.active.values()].flatMap((s) => {
      const agreed = saved?.[skillKey(s)];
      return Array.isArray(agreed) ? (s.allowedTools ?? []).filter((r) => agreed.includes(r)) : [];
    });
  }

  /** The skill in use whose list, once agreed to, lets this call run (`covers`), or null */
  offer(saved: Saved, covers: (rules: string[]) => boolean): SkillOffer | null {
    const agreed = this.rules(saved);
    for (const s of this.active.values()) {
      const tools = s.allowedTools ?? [];
      if (tools.length && tools.some((r) => !agreed.includes(r)) && covers([...agreed, ...tools])) return { name: s.name, key: skillKey(s), tools };
    }
    return null;
  }

  /**
   * The note for a file the session read, changed or was given: the skills whose `paths` cover it and that the model
   * has not been told of ('' for none). After a compaction dropped the note, the next such file brings it again.
   */
  noteFor(file: string, skills: Skill[], cwd: string, messages: () => Msg[]): string {
    const abs = path.resolve(cwd, file);
    const hits = skills.filter((s) => s.modelInvocable && s.description && s.body && !this.active.has(s.path) && !this.told.has(s.name) && skillCovers(s, abs, cwd));
    if (!hits.length) return '';
    const texts = messages().map((m) => textOf(m.content));
    const fresh = hits.filter((s) => !texts.some((t) => hasSkill(t, s.name)));
    for (const s of fresh) this.told.add(s.name);
    return fresh.length ? skillNote(path.relative(cwd, abs) || abs, fresh) : '';
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p && typeof p === 'object' && 'text' in p ? String((p as { text: unknown }).text) : '')).join('\n');
}
