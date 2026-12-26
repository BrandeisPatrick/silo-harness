// What one try of a case is started with: a process of its own gets it on standard input (case-try.ts), works in a fresh
// copy of the project, and leaves what came of it in a file.

import type { CaseInfo } from '../../shared/cases';
import type { SiloRunOptions } from '../../shared/types';
import type { CopyOf } from '../config';
import type { CaseWork } from './here';

/** How the tries work: what `silo run` takes, but for what the case itself says */
export type TryOptions = Pick<SiloRunOptions, 'dataDir' | 'appRoot' | 'version' | 'mode' | 'provider' | 'model' | 'allow' | 'deny' | 'sandbox' | 'mcp' | 'secrets'>;

export interface TryJob {
  case: CaseInfo;
  work: CaseWork;
  options: TryOptions;
  of: CopyOf;
  /** The folder it works in, in the copy */
  cwd: string;
  /** The folder its conversation goes into; what came of it is beside it, in OUTCOME */
  keep: string;
  /** What its script was when it was agreed to (CaseFile.script) */
  script?: string;
  /** Who started it agreed to what the flow of the project runs */
  agree?: true;
}

/** The file with what came of a try (CaseTry), beside its conversation's folder */
export const OUTCOME = 'try.json';
/** A plain run may take so long when the case does not say. A flow has limits of its own. */
export const USUAL_SECONDS = 30 * 60;
