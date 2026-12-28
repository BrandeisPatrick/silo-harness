// Cases: what an agent or a flow must get right, on examples of the people it works for (docs/cases.md). parse.ts reads
// one, files.ts finds them and what the user agreed to, here.ts holds one against the project, runner.ts gives each try a
// copy and a process of its own (../case-try.ts), where nothing acts outside (outside.ts) and grade.ts says whether it
// passed. results.ts keeps what came of it; terminal.ts and report.ts show it.
export { agreed, type CaseFile, loadCases, ownCases, readCase, withAgreed } from './files';
export { duration, grade, type MadeCall, sameName } from './grade';
export { fitsFlow } from './here';
export { OUTCOME, type TryJob, type TryOptions, USUAL_SECONDS } from './job';
export { nothingOutside, type Outside } from './outside';
export { below, fileOf, parseCase, scriptOf } from './parse';
export { reportPage } from './report';
export { changesSince, exitCode, lastOf, readResultFile, resultsOf, stateOf, writeResult } from './results';
export { type CasesEvent, MOST_PARALLEL, runCases } from './runner';
export { Cases, columnsFor, elsewhere, NotAllowed } from './service';
export { listText, resultText } from './terminal';
