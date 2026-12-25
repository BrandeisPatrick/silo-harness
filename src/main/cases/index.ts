// Cases: what an agent or a flow must get right, on examples of the people it works for (docs/cases.md). parse.ts reads
// one, files.ts finds them and what the user agreed to.
export { agreed, type CaseFile, loadCases, readCase, withAgreed } from './files';
export { parseCase } from './parse';
