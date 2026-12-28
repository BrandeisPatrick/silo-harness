// Spaces: a closed place per customer (src/main/platform/space.ts, src/main/spaces). Types only.

export type SpaceColour = 'grey' | 'red' | 'orange' | 'yellow' | 'green' | 'teal' | 'blue' | 'purple' | 'pink';

/** What of your own a space can also read; none unless its space.json says so */
export type SpaceShares = 'skills' | 'agents' | 'instructions' | 'mcp';

/** Whose name commits made in the space carry */
export interface SpaceGit {
  name: string;
  email: string;
}

/** A space, as its space.json has it */
export interface SpaceInfo {
  name: string;
  colour: SpaceColour;
  git?: SpaceGit;
  useMine: SpaceShares[];
  /** When it was made (ISO), if the file says */
  createdAt?: string;
}

/** One space as the window shows it; `hex`: the colour of its dot */
export interface SpaceShown {
  name: string;
  colour: SpaceColour;
  hex: string;
}

export interface SpacesRpc {
  /** The space this window is in (null: none), every space there is, and the colours a new one can have */
  'spaces.list': () => { here: SpaceShown | null; all: SpaceShown[]; colours: { colour: SpaceColour; hex: string }[] };
  /** Makes a space and opens its window. Fails in plain words. `mine`: it also reads your own skills, agents and instructions */
  'spaces.create': (o: { name: string; colour: SpaceColour; mine: boolean }) => void;
  /** Opens the window of a space, or brings it forward; null: the one without a space. As File → Open space does */
  'spaces.open': (name: string | null) => void;
}

export interface SpacesEvents {
  /** File → New space…: the dialog opens */
  'spaces:new': null;
}
