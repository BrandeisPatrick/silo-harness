// The files every session is told first, as Settings → Instructions lists and edits them. Types only.

export interface InstructionFileInfo {
  /** Where it is; the window names it by this and may name no other */
  path: string;
  /** From the project's root, or from your home folder */
  label: string;
  scope: 'user' | 'project' | 'plugin';
  /** Of a plugin that is on: its name. The window lists it and cannot write it */
  plugin?: string;
  /** One of the session's other folders, when it is from there */
  folder?: string;
  /** What it adds in characters, with what it imports; 0: there is no such file yet */
  size: number;
  /** All of them together are more than what is sent: this one is shortened, or left out */
  cut?: 'shortened' | 'left out';
  /** In a space: yours in every space, which this one only reads */
  shared?: boolean;
}

export interface InstructionsInfo {
  /** The files in effect, in the order the agent reads them */
  files: InstructionFileInfo[];
  /** The ones that can be written now: yours, and the project's, while there is none */
  open: InstructionFileInfo[];
  /** How much of them is sent at most, in characters */
  budget: number;
}

export interface InstructionsRpc {
  'instructions.list': () => InstructionsInfo;
  /** The file as it is on disk */
  'instructions.read': (path: string) => string;
  /** Saves it. `was`: the text it was opened with; refused when somebody else changed the file since. An empty text is a file that says nothing, not one that is gone. */
  'instructions.write': (path: string, text: string, was: string) => InstructionsInfo;
}
