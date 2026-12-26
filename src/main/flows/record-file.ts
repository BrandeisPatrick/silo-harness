// A run's record as a file: read from the run's folder, written where somebody wants it. For the window, for
// `silo run --record`, and for `silo flow record`, which finds a run of the app as well as one of a command.

import fs from 'node:fs';
import path from 'node:path';
import { readJournal, runIds, runsFolder } from './journal';
import { commandRuns } from './kept';
import { type FlowRecord, recordOf } from './record';
import { recordText } from './record-text';
import { localUser, noteRecord } from './signature';
import { replay } from './state';
import { FlowError } from './unattended';

export type RecordFormat = 'markdown' | 'json';

/** What a file's name asks for: JSON for .json, else Markdown */
export const formatFor = (file: string): RecordFormat => (/\.json$/i.test(file) ? 'json' : 'markdown');

/** The record of the run in this folder, as it stands now */
export function readRecord(dir: string, made: { now: number; by: string } = { now: Date.now(), by: localUser() }): FlowRecord {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(dir, 'flow.md'), 'utf8');
  } catch (err) {
    throw new FlowError(`The copy of the flow file that belongs to this run could not be read (${(err as NodeJS.ErrnoException).code}), and a record without it would not be whole.`, false);
  }
  const record = recordOf(readJournal(dir), raw, made);
  if (!record) throw new FlowError('The journal of this run could not be read.', false);
  return record;
}

export const recordAs = (record: FlowRecord, format: RecordFormat): string => (format === 'json' ? `${JSON.stringify(record, null, 2)}\n` : recordText(record));

/** Writes the record of the run in `dir`. A file that is there is replaced. */
export function writeRecord(dir: string, file: string, format = formatFor(file), made?: { now: number; by: string }): void {
  const text = recordAs(readRecord(dir, made), format);
  try {
    fs.writeFileSync(file, text);
    noteRecord(dir, file, text);
  } catch (err) {
    throw new FlowError(`The record could not be written to ${file} (${(err as NodeJS.ErrnoException).code}).`, false);
  }
}

/** The folder of a run, of the app's or a command's; `last`: the newest of this project, over or not */
export function recordedRun(dataDir: string, name: string, cwd: string): string {
  const all = [commandRuns(dataDir), runsFolder(dataDir)].flatMap((root) => runIds(root).map((id) => ({ id, dir: path.join(root, id) })));
  const of = (dir: string): string | undefined => replay(readJournal(dir))?.cwd;
  const found = name === 'last' ? all.sort((a, b) => (a.id < b.id ? 1 : -1)).find((r) => of(r.dir) === cwd) : all.find((r) => r.id === name);
  if (!found) throw new FlowError(name === 'last' ? `No flow has run in ${cwd}.` : `There is no run ${name} of a flow.`);
  return found.dir;
}
