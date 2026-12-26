import { folderLines, isSkillOff, rescanSkill, skillFor, substituteArguments, supportingFiles, unescapeArguments, withSkillDir, type Skill } from './skills';
import { skillRead, type Tool } from '../tools';

/** A skill's body (with `args` in its placeholders), and where its files are */
export function skillText(skill: Skill, args = ''): string {
  const body = withSkillDir(skill.body, skill.dir, skill.plugin);
  const { files, total } = supportingFiles(skill);
  return `<skill name="${skill.name}">\n${args ? substituteArguments(body, args) : unescapeArguments(body)}\n</skill>\n\n${folderLines(skill, files, total).join('\n')}`;
}

/** What the skill tool returns for a skill: its text, and any problems with it. */
export function skillToolResult(skill: Skill, args = ''): string {
  const parts = [skillText(skill, args)];
  if (skill.problems.length) parts.push(`Problems with this skill (see docs/skills.md):\n${skill.problems.map((p) => `- ${p}`).join('\n')}`);
  parts.push("Follow these instructions for the user's request now.");
  return parts.join('\n\n');
}

export const skillTool: Tool = {
  name: 'skill',
  description:
    'Load a skill by name and follow its instructions. Skills are reusable procedures listed in the system prompt. Call this before starting a task that matches a skill. A skill written during this session can be loaded too; the result lists any problems with it.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Skill name exactly as listed' },
      arguments: { type: 'string', description: 'What it works on, as typed after /name' },
    },
    required: ['name'],
  },
  async run(args, ctx) {
    const name = String(args.name ?? '').trim().replace(/^\//, '');
    let skill = skillFor(ctx.skills, name, ctx.app?.store.get(ctx.sessionId)?.agent?.name);
    // A skill written since the list was read: look again. The run's own list stays as it is, so the system prompt
    // (and the provider's cache of it) does not change until the next message.
    skill ??= rescanSkill(ctx.cwd, name);
    if (skill && isSkillOff(skill.name, ctx.config?.skillsOff)) throw new Error(`The user turned the skill "${skill.name}" off (Settings → Skills). Do the task without it.`);
    if (!skill) {
      const available = ctx.skills.filter((s) => s.modelInvocable).map((s) => s.name).join(', ') || '(none)';
      throw new Error(`Unknown skill "${name}". Available skills: ${available}`);
    }
    if (!skill.modelInvocable) {
      const problems = skill.problems.length ? ` Problems: ${skill.problems.join('; ')}.` : ' It has no problems.';
      throw new Error(`"${skill.name}" is run by the user only, with /${skill.name}.${problems}`);
    }
    if (!skill.body) throw new Error(`Skill "${skill.name}" has no instructions. Problems: ${skill.problems.join('; ')}`);
    ctx.skillLoaded?.(skill);
    skillRead(ctx.sessionId, skill.path);
    return { content: skillToolResult(skill, String(args.arguments ?? '').trim()) };
  },
};
