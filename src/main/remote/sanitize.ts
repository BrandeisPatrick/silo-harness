// What of a session the remote page gets to see. Images stay on the Mac (a phone on a shared network should not pull
// screenshots and pasted pictures), long tool results are cut, and stored-file paths are left out.

import type { FlowFileChange, FlowFiles, FlowRun, FlowSignoff } from '../../shared/flows';
import type { AgentEvent, ArtifactInfo, FileChange, LiveState, MessageOrigin, TranscriptItem } from '../../shared/types';
import type { ImageInfo } from '../../shared/images';
import type { AutoBlock } from '../../shared/auto-mode';
import { tilde } from '../platform';
import { cutChange } from '../tools';

export const MAX_RESULT = 20_000;
/** The longest text to sign, all its results together: nobody reads more than that on a phone */
export const MAX_SIGN = 200_000;

/** A transcript item as the remote page receives it: a user item has an image count instead of data URLs. */
export type RemoteItem =
  | { role: 'user'; text: string; images?: number; turn?: number; origin?: MessageOrigin; from?: string }
  | Exclude<TranscriptItem, { role: 'user' } | { role: 'artifact' } | { role: 'image' } | { role: 'auto_blocked' }>
  /** `allowable`: the block is one of this app session's, so Allow works (api.ts sets it) */
  | { role: 'auto_blocked'; block: AutoBlock; allowable?: boolean }
  | { role: 'artifact'; artifact: RemoteArtifact }
  | { role: 'image'; image: RemoteImage };

type RemoteArtifact = Pick<ArtifactInfo, 'id' | 'title' | 'kind' | 'version'>;
type RemoteImage = Pick<ImageInfo, 'id' | 'name' | 'caption' | 'width' | 'height'>;

export function cut(s: string, max = MAX_RESULT): string {
  return s.length > max ? `${s.slice(0, max)}\n… (${s.length - max} more characters on the Mac)` : s;
}

/** A change with as many of its lines as a phone gets of a result, and how many it does not get */
const phoneChange = <T extends { change?: FileChange }>(of: T): T => (of.change ? { ...of, change: cutChange(of.change, 400, MAX_RESULT) } : of);

const artifact = (a: ArtifactInfo): RemoteArtifact => ({ id: a.id, title: a.title, kind: a.kind, version: a.version });
const image = (i: ImageInfo): RemoteImage => ({ id: i.id, name: i.name, caption: i.caption, width: i.width, height: i.height });

export function remoteItem(item: TranscriptItem): RemoteItem {
  switch (item.role) {
    case 'user': {
      const out: Extract<RemoteItem, { role: 'user' }> = { role: 'user', text: item.text };
      if (item.images?.length) out.images = item.images.length;
      if (item.turn !== undefined) out.turn = item.turn;
      // Where it came from when it was not typed (another session, a schedule, …), so the page can label it
      if (item.origin && item.origin !== 'user' && item.origin !== 'queue') out.origin = item.origin;
      if (item.from) out.from = item.from;
      return out;
    }
    case 'tool':
      return phoneChange({ ...item, result: cut(item.result) });
    // The page has no proposal cards: a dream's proposal reads as the tool call it was
    case 'proposal':
      return { role: 'tool', name: item.name, args: item.args, result: cut(item.result), ok: true };
    case 'artifact':
      return { role: 'artifact', artifact: artifact(item.artifact) };
    case 'image':
      return { role: 'image', image: image(item.image) };
    default:
      return item;
  }
}

export type RemoteLive = Omit<LiveState, 'queue'> & { queue: { id: string; text: string; images: number; createdAt: number }[] };

export function remoteLive(live: LiveState): RemoteLive {
  return {
    ...live,
    approvals: live.approvals.map(phoneChange),
    tools: live.tools.map(({ output: _output, ...call }) => call),
    queue: live.queue.map((q) => ({ id: q.id, text: q.text, images: q.attachments?.length ?? 0, createdAt: q.createdAt })),
  };
}

/** An agent event for the stream, or null when it carries nothing the page uses. */
export function remoteEvent(ev: AgentEvent): unknown | null {
  switch (ev.type) {
    case 'tool_end': {
      // (the shell sandbox's mark is the desktop row's; the phone has no use for it)
      const { image: _image, sandbox: _sandbox, ...rest } = ev;
      return phoneChange({ ...rest, result: cut(ev.result) });
    }
    case 'approval_request':
      return phoneChange(ev);
    // What a run ran with and its totals are for the history log, not the phone
    case 'run_start': {
      const { info: _info, ...rest } = ev;
      return rest;
    }
    case 'run_end': {
      const { result: _result, ...rest } = ev;
      return rest;
    }
    case 'image':
      return { type: 'image', image: image(ev.image) };
    case 'artifact':
      return { type: 'artifact', action: ev.action, artifact: artifact(ev.artifact) };
    // Token counts, the cost, the context meter and the status line's progress are desktop chrome; the remote has no
    // use for them.
    case 'usage':
    case 'cost':
    case 'context':
    case 'input_progress':
    case 'stream_idle':
    case 'check_status':
    // (what a command prints while it runs is the desktop row's; the phone gets the result)
    case 'tool_output':
      return null;
    default:
      return ev;
  }
}

/** A flow's run that waits for a person, as the page lists it. `hash`: of what there is to sign now. */
export interface RemoteWait {
  run: string;
  flow: string;
  /** FlowRun.about */
  about?: string;
  startedAt: number;
  step: string;
  why?: FlowSignoff['why'];
  hash: string;
}

/** The text to sign. `cut`: it is too long to show all of it, so it is approved on the Mac: nobody signs what they could not see. */
export interface RemoteSignoff extends RemoteWait, FlowFiles {
  person: string;
  text: string;
  shows: FlowSignoff['shows'];
  before?: FlowSignoff['before'];
  through?: string[];
  uncovered?: string;
  flowNow?: string;
  mayNot?: string;
  twice?: string;
  since?: string;
  cut?: true;
}

export function remoteWait(run: FlowRun, { step, why, hash }: FlowSignoff): RemoteWait {
  return { run: run.id, flow: run.flow.name, ...(run.about ? { about: run.about } : {}), startedAt: run.startedAt, step, ...(why ? { why } : {}), hash };
}

/** The changed files as the window tells of them */
const toldFiles = (s: FlowFiles): FlowFiles => ({
  ...(s.files?.length ? { files: s.files.map((f) => tilde(f)) } : {}),
  ...(s.how ? { how: Object.fromEntries(Object.entries(s.how).map(([f, how]) => [tilde(f), how])) } : {}),
  ...(s.folders ? { folders: s.folders.map((x) => ({ ...x, folder: tilde(x.folder) })) } : {}),
  ...(s.more ? { more: s.more } : {}),
  ...(s.left ? { left: s.left } : {}),
  ...(s.out ? { out: s.out.map(({ name, at }) => ({ name: tilde(name), at })) } : {}),
  ...(s.mayLeave ? { mayLeave: s.mayLeave.map((f) => tilde(f)) } : {}),
  ...(s.others ? { others: s.others.map((x) => ({ ...x, files: x.files.map((f) => tilde(f)) })) } : {}),
});

/** So many lines a phone gets of the whole list */
const MAX_CHANGED = 2000;
export const remoteChanged = (all: FlowFileChange[]): { files: FlowFileChange[]; more?: number } => ({ files: all.slice(0, MAX_CHANGED).map((f) => ({ ...f, name: tilde(f.name) })), ...(all.length > MAX_CHANGED ? { more: all.length - MAX_CHANGED } : {}) });

/** The files a page names, as the run knows them */
export const namedOnPage = (files: unknown[], s: FlowSignoff): string[] => files.map((f) => [...(s.mayLeave ?? []), ...(s.out ?? []).map((x) => x.name)].find((name) => tilde(name) === f) ?? String(f));

export function remoteSignoff(run: FlowRun, s: FlowSignoff): RemoteSignoff {
  let left = MAX_SIGN;
  let short = false;
  const fit = (text: string): string => {
    const out = cut(text, Math.max(0, left));
    if (out !== text) short = true;
    left -= text.length;
    return out;
  };
  const text = fit(s.text);
  const shows = s.shows.map((x) => ({ title: x.title, markdown: fit(x.markdown) }));
  return { ...remoteWait(run, s), person: s.person, text, shows, ...toldFiles(s), ...(s.before ? { before: s.before } : {}), ...(s.through ? { through: s.through } : {}), ...(s.uncovered ? { uncovered: s.uncovered } : {}), ...(s.flowNow ? { flowNow: s.flowNow } : {}), ...(s.mayNot ? { mayNot: s.mayNot } : {}), ...(s.twice ? { twice: s.twice } : {}), ...(s.since ? { since: s.since } : {}), ...(short ? { cut: true } : {}) };
}
