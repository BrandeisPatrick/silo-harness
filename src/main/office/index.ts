// Word, Excel and PowerPoint files: a zip of XML parts, read and written with nothing but Node (zip.ts, xml.ts). Whatever
// takes such a file apart runs in a process of its own (run.ts starts child.ts).
export type { OfficeAnswer, OfficeAsk } from './child';
export { csvRows, csvText } from './csv';
export type { Shown } from './parts';
export { extensionOf, isOffice, isOfficePath, MAX_OFFICE_BYTES, officeRun, officeWords } from './run';
