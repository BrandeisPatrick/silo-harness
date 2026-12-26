// What tells one run of a flow from another: the answers it was started with, in a few words. They stand beside the flow's
// name wherever a run is named. Pure.

import type { FlowInfo } from '../../shared/flows';
import { scrub, SECRET_ENV_NAME } from '../platform';
import { clip } from './material';

/** So many answers, each so long, and all of them together */
const ANSWERS = 3;
const EACH = 32;
const WHOLE = 64;

/** Of a path the end says which one it is */
const short = (text: string): string => (text.length > EACH && /^\S*\/\S+$/.test(text) ? `…${text.slice(1 - EACH)}` : clip(text, EACH));

/**
 * "1042, urgent", in the order the flow asks; undefined: it asks for nothing. An answer whose name says that it is a key or
 * a password is never among them, nor is a secret the app knows.
 */
export function aboutOf(flow: Pick<FlowInfo, 'asks'>, answers: Record<string, string>): string | undefined {
  const said = flow.asks.filter((a) => !SECRET_ENV_NAME.test(a.name)).map((a) => short(scrub((answers[a.name] ?? '').slice(0, 2000))));
  return clip(said.filter(Boolean).slice(0, ANSWERS).join(', '), WHOLE) || undefined;
}

/** "2026-12-26 14:05", for a run that has nothing else to tell it by */
export function beganAt(time: number): string {
  const d = new Date(time);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "claim · 1042": a run by its name */
export const titleOf = ({ name, about }: { name: string; about?: string }): string => (about ? `${name} · ${about}` : name);
/** The same of a run as its journal has it */
export const titleIn = (state: { flow: FlowInfo; words: Record<string, string> }): string => titleOf({ name: state.flow.name, about: aboutOf(state.flow, state.words) });
