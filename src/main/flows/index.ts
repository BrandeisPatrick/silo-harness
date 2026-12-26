// Flows: several agents working together after a file the user can read and change (docs/flows.md). parse.ts reads the
// file, journal.ts keeps what happened in a run, runner.ts decides what comes next, unattended.ts runs one for a command,
// record.ts is what is kept of one, and outcomes.ts what each step gave, for who holds it against what was expected.
export { beganAt } from './about';
export { stateLine } from './describe';
export { allSteps, didYouMean, mayStart, parseFlow } from './parse';
export { ownFlows } from './files';
export { type RecordFormat, readRecord, recordAs, recordedRun, writeRecord } from './record-file';
export { commandRuns } from './kept';
export { limitsText } from './limits';
export { countRuns, type FlowRunsKept, type RecordsWritten, runsIn, writeRecords } from './listed';
export { outcomesOf, type StepOutcome, waitsAt } from './outcomes';
export { CHANGED, changedOf } from './signature';
export { toldFiles } from './material';
export { commandUser, drive, findCommandRun, FlowError, flowNamed, KEEP_FLOW_RUNS, lockRun, modeOfRun, newCommandRun, nextStep, toAgree } from './unattended';
