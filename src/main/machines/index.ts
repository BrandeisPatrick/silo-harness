// Other machines over SSH: the connection (ssh.ts), files on it (sftp.ts), and one way to files (disk.ts) and to git (git.ts, with
// the programs a repository can name in git-programs.ts) here and there.
export { type Disk, diskOf, type Entry, filesThere, fileToOpen } from './disk';
export { configEnv, git, GitError, type GitOptions, type Look, lookAt, quiet } from './git';
export { quieted, type Setting, startedBy } from './git-programs';
export { closeMachines, Machine, machine, MachineError, type MachineFacts, type MachineRun, quoted } from './ssh';
export { hostNames, openFolder, parsePlace } from './open';
