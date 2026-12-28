// What the app reads in the project: the instruction files (instructions.ts), skills and slash commands (skills.ts),
// their tools and files (skill-rules.ts) and the skill tool (skill-tool.ts), the session's other folders (folders.ts), the file index for @-mentions (files.ts) and the mentions expanded into a message
// (mentions.ts), custom agents (agents.ts, those of the app: builtin-agents.ts, writing one: agent-edit.ts), what changed in the session and in git (changes.ts, since a moment: since.ts, listing.ts; one change of a file: change-parts.ts; what is kept of a file before a change: snapshots.ts, of a large one: copies.ts), the commit of it (commit.ts), git worktrees (worktrees.ts) and copies nothing leads back from (copy.ts).
export { allowsTool, readTools } from './agent-tools';
export { openAgent, readAgentText, saveAgent } from './agent-edit';
export { agentInfo, agentsOfPlugin, agentsOn, agentsPrompt, type AgentFile, builtinAgents, findAgent, insteadOf, loadAgents } from './agents';
export { type Picked, pickFile, readPicked } from './bring-in';
export { diffOf, gitInfo, listChanges, putChangeBack, repositories, revertChange, undoChangePart, writtenBy, writtenSince } from './changes';
export { commitFiles, commitInfo, diffText, pushBranch, recentSubjects } from './commit';
export { indexThere, searchFiles } from './files';
export { repositoryOf, withFolder } from './folders';
export { appendInstruction, INSTRUCTION_FILES, type InstructionFile, INSTRUCTIONS_BUDGET, instructionsPrompt, loadInstructions, pluginInstructions, projectFolders, readInstructionsThere, USER_INSTRUCTION_NAMES, userInstructionsFile } from './instructions';
export { copyAgain, copyProject, type ProjectCopy } from './copy';
export { expandMentions, FILE_BLOCK_RE, mentionedPaths } from './mentions';
export { saveOwn } from './own-file';
export { filesNamed, type MarkedPlugin, marksOf, marksOfWords } from './plugin-marks';
export { publicKey, signedBy, type Signers } from './plugin-keys';
export { digestOf, type InstalledFiles, installedFilesPath, isMade, layLocal, LOCAL, localFiles, localLayer, madeAnew, movedPath, type PluginFiles, readInstalledFiles, versionDir, versionsDir, writeInstalledFiles } from './plugin-local';
export { byNeeds, dayOf, entryBrings, fillPluginText, freeName, gatePlugins, type InstalledPlugin, installedPlugins, isPluginName, looksLikePlugin, onlySigned, type PackageOptions, pathInside, type PluginAsked, pluginData, PluginError, pluginRefused, type PluginPackage, type PluginParts, type PluginRecord, type PluginRecords, type PluginServer, pluginsDir, type PluginText, pluginValues, type PluginVersion, pluginServers, pluginsOn, pluginText, readPackage, readRecords, recordsFile, recordsProblem, secretsIn, writeRecords } from './plugins';
export { officeText } from './office-text';
export { MAX_PART, namesFile, partProblem, PROMPT_PARTS } from './prompt-names';
export { type Changed, changedSince, type Held, heldAt, markProject, NAMED_LEFT, type ProjectMark } from './since';
export { contentHash, GONE, holds, type Listing } from './listing';
export { hasSkill, SKILL_NOTE_RE, skillCovers, skillNote } from './skill-rules';
export { skillText, skillTool } from './skill-tool';
export { expandSlashCommand, findSkill, isSkillOff, loadSkills, ownSkills, rescanSkill, type Skill, skillFor, skillsOfPlugin, skillsOn, skillsPrompt, SLASH_RE, supportingFiles, toInfo, withSkillDir, unknownCommand } from './skills';
export { copiesIn, MAX_COPY } from './copies';
export { asLeft, forked, isKept, keep, type Kept, keptBytes, type Mark, markOf, MAX_LOG, readNow, realFile, replaceFile, setLeft, type Snapshot, snapshotOf, type Written } from './snapshots';
export { createWorktree, INCLUDE_FILE, inWorktree, listWorktrees, type NewWorktree, noteWorktree, removeUntouched, removeWorktree, whyNoWorktree, worktreeBranch, WorktreeError, worktreeInfo, worktreeNote } from './worktrees';
