// Who judges an action in Auto mode: a Checker gives a verdict on it, and today's is a model (classifier.ts). What must
// hold whoever judges is not here but around it, in auto-mode.ts autoCheck: no verdict and an error block, the counters
// and the pause, that a browser action left open shows its card, and what the window is told.
import type { AppConfig } from '../../shared/types';
import { callSource, type CallInfo, type CallSource, type Usage } from '../providers';
import type { Session } from '../sessions';
import { candidateRefused, classifierRequest, classifierTarget, isModelRefusal, parseVerdict, runClassifier, type ClassifiedAction, type ClassifierTarget, type Verdict } from './classifier';

/** What a verdict may go by besides the action itself */
export interface CheckFacts {
  cfg: AppConfig;
  session: Session;
  /** The sessions a sub-session was started from, its own parent first */
  parents: readonly Session[];
  /** The user's earlier answers, a line each */
  learned: readonly string[];
  /** A browser action: `ask` is a verdict too, and shows its card */
  mayAsk: boolean;
}

export interface Checker {
  /** Who it is, for the user ("Anthropic · claude-haiku-5-5") */
  readonly label: string;
  /** The verdict; null when what came back is none. Throws when it could not be asked: a connection error when it was not even reached. */
  check(action: ClassifiedAction, facts: CheckFacts, signal?: AbortSignal): Promise<Verdict | null>;
}

/** A model reads the action and what led to it. `charge`: what its call used goes to the session's cost. */
export function modelChecker(target: ClassifierTarget, charge: (src: CallSource | null, usage: Usage, info: CallInfo) => void): Checker {
  return {
    label: target.label,
    async check(action, facts, signal) {
      const { cfg } = facts;
      const ask = (t: ClassifierTarget) => {
        const sent = Date.now();
        return runClassifier(t, classifierRequest(facts.session, cfg, action, facts.learned, undefined, facts.parents), signal, undefined, (usage) => charge(callSource(t.cfg), usage, { for: 'check', ms: Date.now() - sent }));
      };
      let raw: string;
      try {
        raw = await ask(target);
      } catch (err) {
        // The faster default model is one this key may not use, or is not there: the session's own model checks
        // instead, now and until the app restarts. Nothing is allowed without a verdict either way.
        if (!target.candidate || !isModelRefusal(err) || signal?.aborted) throw err;
        candidateRefused.add(target.candidate);
        const own = classifierTarget(cfg);
        if (!own || own.candidate) throw err;
        console.warn(`[auto] ${target.label} is not available to this key; the check runs on ${own.label}`);
        raw = await ask(own);
      }
      const verdict = parseVerdict(raw, { ask: facts.mayAsk });
      if (!verdict) console.warn('[auto] the safety check gave no decision:', raw.slice(0, 200));
      return verdict;
    },
  };
}
