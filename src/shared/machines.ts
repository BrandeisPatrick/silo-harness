// Sessions on another machine over SSH (app/machines.ts): what the window asks. Types only.

export interface MachinesRpc {
  /** The machines ~/.ssh/config names */
  'machines.hosts': () => string[];
  /** Connects, and moves the session on screen to a folder there ('' or ~: the home folder). Fails in plain words */
  'machines.open': (host: string, folder: string) => { dir: string };
}
