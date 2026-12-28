// The instructions of the skills a conversation loaded, as they stand in its messages: a <skill name="…"> block, from
// the skill tool's result or from the user's /name (workspace/skills.ts, skill-tool.ts). They are what the model works
// by, not output it has read: context saving leaves them whole, and a compaction carries them over to the brief.
import { textOf } from './message-text';
import type { Msg } from './sessions';

/** A skill at most this long (about 5,000 tokens) is left whole by pruning, and carried whole by a compaction */
export const SKILL_KEEP_CHARS = 20_000;
/** The skills carried over take at most this share of the context window, and this many characters */
const CARRY_SHARE = 0.05;
const CARRY_MAX_CHARS = 100_000;
/** Less room than this is not worth a cut skill: it is named instead */
const CARRY_MIN_CHARS = 1500;
const HEADING = '## Skills loaded earlier';
const CUT = '[… cut here to save context; load the skill again for the rest]';

/** A tool result that is a loaded skill */
export const isSkillResult = (text: string): boolean => text.startsWith('<skill name="') && text.includes('\n</skill>');

interface Block {
  name: string;
  body: string;
  /** Its "Base directory: …" line, when it came with one */
  dir: string;
}

function blocksIn(text: string): Block[] {
  const re = /<skill name="([^"\n]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n(Base directory: [^\n]+))?/g;
  return [...text.matchAll(re)].map((m) => ({ name: m[1], body: m[2], dir: m[3] ?? '' }));
}

/** The skills in `messages`, the one loaded last first; of a skill loaded twice, the newer. */
function skillsIn(messages: readonly Msg[]): Block[] {
  const latest = new Map<string, Block>();
  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'tool') continue;
    const text = textOf(m.content).text;
    if (m.role === 'tool' && !isSkillResult(text)) continue;
    // An earlier brief has them newest first
    for (const b of blocksIn(text).reverse()) {
      latest.delete(b.name);
      latest.set(b.name, b);
    }
  }
  return [...latest.values()].reverse();
}

/**
 * What a brief says about the skills in the messages it replaces, but for those `kept` still holds: their instructions,
 * the newest first, within about 5% of a window of `limit` tokens; the ones there is no room for are named. '' for none.
 */
export function foldedSkillsText(folded: readonly Msg[], kept: readonly Msg[], limit: number): string {
  const still = new Set(skillsIn(kept).map((b) => b.name));
  const skills = skillsIn(folded).filter((b) => !still.has(b.name));
  if (!skills.length) return '';
  let room = Math.min(CARRY_MAX_CHARS, Math.round(limit * CARRY_SHARE * 4));
  const out: string[] = [];
  const named: string[] = [];
  for (const s of skills) {
    const max = Math.min(room, SKILL_KEEP_CHARS);
    if (s.body.length > max && max < CARRY_MIN_CHARS) {
      named.push(s.name);
      continue;
    }
    let body = s.body;
    if (body.length > max) {
      const end = body.lastIndexOf('\n', max);
      body = `${body.slice(0, end > 0 ? end : max)}\n${CUT}`;
    }
    room -= body.length;
    out.push(`<skill name="${s.name}">\n${body}\n</skill>${s.dir ? `\n\n${s.dir}` : ''}`);
  }
  const parts = [HEADING];
  if (out.length) parts.push('Keep to these instructions where the work they were loaded for goes on.', ...out);
  if (named.length) parts.push(`Loaded earlier too, and left out here (load one again if its work goes on): ${named.join(', ')}.`);
  return parts.join('\n\n');
}
