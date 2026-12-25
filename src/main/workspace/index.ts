// What the app reads in the project: the instruction files (instructions.ts), skills and slash commands (skills.ts),
// their tools and files (skill-rules.ts) and the skill tool (skill-tool.ts), the session's other folders (folders.ts), the file index for @-mentions (files.ts) and the mentions expanded into a message
// (mentions.ts), custom agents (agents.ts, those of the app: builtin-agents.ts, writing one: agent-edit.ts), what changed in the session and in git (changes.ts, since a moment: since.ts, listing.ts; one change of a file: change-parts.ts; what is kept of a file before a change: snapshots.ts), the commit of it (commit.ts), and git worktrees (worktrees.ts).
export { allowsTool, readTools } from './agent-tools';
export { openAgent, saveAgent } from './agent-edit';
export { agentInfo, agentsOfPlugin, agentsOn, agentsPrompt, type AgentFile, findAgent, loadAgents } from './agents';
export { diffOf, gitInfo, listChanges, putChangeBack, repositories, revertChange, undoChangePart } from './changes';
export { commitFiles, commitInfo, diffText, pushBranch, recentSubjects } from './commit';
export { indexThere, searchFiles } from './files';
export { repositoryOf, withFolder } from './folders';
export { appendInstruction, INSTRUCTION_FILES, type InstructionFile, instructionsPrompt, loadInstructions, projectFolders, readInstructionsThere, USER_INSTRUCTION_NAMES, userInstructionsFile } from './instructions';
export { expandMentions, FILE_BLOCK_RE, mentionedPaths } from './mentions';
export { type InstalledPlugin, installedPlugins, isPluginName, looksLikePlugin, type PackageOptions, pathInside, pluginData, PluginError, type PluginPackage, type PluginParts, type PluginRecord, type PluginRecords, type PluginServer, pluginsDir, pluginServers, pluginsOn, readPackage, readRecords, recordsFile, writeRecords } from './plugins';
export { namesFile, partProblem, PROMPT_PARTS } from './prompt-names';
export { changedSince, markProject, type ProjectMark } from './since';
export { contentHash, type Listing } from './listing';
export { hasSkill, SKILL_NOTE_RE, skillCovers, skillNote } from './skill-rules';
export { skillText, skillTool } from './skill-tool';
export { expandSlashCommand, findSkill, loadSkills, rescanSkill, type Skill, skillsOfPlugin, skillsOn, skillsPrompt, SLASH_RE, supportingFiles, toInfo, withSkillDir } from './skills';
export { asLeft, keep, type Kept, keptBytes, type Mark, markOf, readNow, realFile, replaceFile, setLeft, type Snapshot, snapshotOf } from './snapshots';
export { createWorktree, INCLUDE_FILE, inWorktree, listWorktrees, type NewWorktree, noteWorktree, removeUntouched, removeWorktree, whyNoWorktree, worktreeBranch, WorktreeError, worktreeInfo, worktreeNote } from './worktrees';
