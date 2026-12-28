// Chat cards: the pull requests, artifacts and documents a reply or a tool result names, drawn in the transcript as
// cards (src/renderer/transcript/chat-cards.ts). What the window asks the main process for them
// (src/main/outputs/setup.ts). Types only.

/** A GitHub pull request as its URL names it. */
export interface PullRequestRef {
  owner: string;
  repo: string;
  number: number;
  /** The canonical URL: https://github.com/<owner>/<repo>/pull/<number> */
  url: string;
}

export type PullRequestState = 'open' | 'draft' | 'merged' | 'closed';

/** The checks on the pull request's head commit, summed up. */
export interface PullRequestChecks {
  state: 'passing' | 'failing' | 'pending';
  total: number;
  passed: number;
  failed: number;
  pending: number;
  /** Of the failed ones, those a change may mend: not cancelled, out of date or waiting for someone's approval */
  broken: number;
}

/**
 * "Keep fixing until green" of a pull request in the session on screen: when its checks have failed, the agent is sent
 * what they printed, until they pass, `max` tries are used up or the user stops it. Off when the app quits.
 */
export interface KeepFixing {
  on: boolean;
  /** Tries since it was switched on */
  tries: number;
  max: number;
  /** Why it switched itself off, for the card ("still failing after 3 tries") */
  note?: string;
}

/**
 * What a card shows of a pull request. `found` is false when `gh` is missing, not signed in, or the call failed: the
 * card then shows what the URL alone gives (the repository, the number and the link) and `error` says why.
 */
export interface PullRequestInfo {
  ref: PullRequestRef;
  found: boolean;
  title?: string;
  state?: PullRequestState;
  /** The author's login */
  author?: string;
  /** When it was opened, merged or closed (per state), ms since the epoch */
  at?: number;
  files?: number;
  additions?: number;
  deletions?: number;
  checks?: PullRequestChecks | null;
  /** The commit the checks are for */
  head?: string;
  /** Its branch is in another repository (a fork) */
  fork?: boolean;
  /** Missing until it was switched on in the session on screen */
  keepFixing?: KeepFixing;
  /** 'approved', 'changes' (changes requested) or 'required' (review required), when GitHub says */
  review?: 'approved' | 'changes' | 'required' | null;
  /** The branch cannot merge as it is */
  conflicts?: boolean;
  /** Why the card has only what the URL gives ("gh is not installed", "gh is not signed in", …) */
  error?: string;
  /** When the main process last asked gh, ms since the epoch */
  fetchedAt: number;
}

/** Where a document went when it was opened. */
export type DocumentOpened = 'pane' | 'external';

export interface ChatCardsRpc {
  /**
   * A pull request's card data, from `gh pr view <url> --json …`. The window asks each time a card is shown; an
   * answer less than a minute old is given again, so gh runs at most once a minute per pull request. Rejects only
   * for a URL that is not a GitHub pull request.
   */
  'cards.pullRequest': (url: string) => PullRequestInfo;
  /**
   * The message behind the card's Fix button: what the failed checks printed is written to a file, and the text asks the
   * agent to read it and mend the branch. Nothing GitHub sent is in the text: it goes to the agent as the user's own
   * words. Rejects when no check fails (any more), or gh cannot say.
   */
  'cards.failedChecks': (url: string) => { text: string };
  /** Switches "Keep fixing until green" for a pull request in the session on screen; what the card shows then. */
  'cards.keepFixing': (url: string, on: boolean) => PullRequestInfo;
  /**
   * Opens a document file the agent wrote: Markdown, plain text, HTML and what is in a Word, Excel, PowerPoint or CSV file
   * in the Browser pane's viewer, anything else (a PDF) with the Mac's default app. `external`: true opens it there in any
   * case, false in none (null: the pane cannot show it). Rejects when the file is gone.
   */
  'cards.openDocument': (path: string, opts?: { external?: boolean }) => DocumentOpened | null;
  /** Shows the document in Finder. */
  'cards.revealDocument': (path: string) => void;
}

export interface ChatCardsEvents {
  /** A pull request that is being kept fixed was asked for again, or that switched: the cards of the session show it */
  'cards:pullRequest': { sessionId: string; info: PullRequestInfo };
}
