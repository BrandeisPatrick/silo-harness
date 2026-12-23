// Other machines over SSH: the connection (ssh.ts), files on it (sftp.ts), and one way to files here and there (disk.ts).
export { type Disk, diskOf, type Entry, filesThere, fileToOpen } from './disk';
export { closeMachines, Machine, machine, MachineError, type MachineFacts, type MachineRun, quoted } from './ssh';
export { hostNames, openFolder, parsePlace } from './open';
