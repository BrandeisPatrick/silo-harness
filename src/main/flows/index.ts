// Flows: several agents working together after a file the user can read and change (docs/flows.md). parse.ts reads the
// file, journal.ts keeps what happened in a run, runner.ts decides what comes next, unattended.ts runs one for a command,
// record.ts is what is kept of one, and outcomes.ts what each step gave, for who holds it against what was expected.
export { beganAt } from './about';
export { signedText, stateLine } from './describe';
export { allSteps, didYouMean, mayStart, parseFlow } from './parse';
export { decidesIn } from './change';
export { ownFlows } from './files';
export { pluginOf } from './release';
export { type RecordFormat, readRecord, recordAs, recordedRun, writeRecord } from './record-file';
export { commandRuns, removePast } from './kept';
export { limitsText } from './limits';
export { countRuns, type FlowRunsKept, type RecordsWritten, runsIn, writeRecords } from './listed';
export { outcomesOf, type StepOutcome, waitsAt } from './outcomes';
export { CHANGED, changedOf } from './signature';
export { toldFiles } from './material';
export { FlowError, lockRun } from './lock';
export { MOST_AT_ONCE } from './runs';
export { inApp } from './taken';
export { commandUser, drive, findCommandRun, flowNamed, KEEP_FLOW_RUNS, modeOfRun, newCommandRun, nextStep, toAgree } from './unattended';
