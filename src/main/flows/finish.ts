// finish_step: how a step hands its result over. It is made for the one step and offered in its session alone. A step
// is over when it was called, never because a model stopped talking; "stuck" is an honest way out of it.

import type { FlowStep } from '../../shared/flows';
import { isRecord } from '../platform';
import type { Tool } from '../tools';
import type { Out } from './journal';
import { entryText, numbered } from './material';

export const FINISH = 'finish_step';
/** A result goes whole into the messages of the steps that get it */
const MAX_RESULT = 100_000;
const MAX_ENTRIES = 1000;

type Args = Record<string, unknown>;

/** What is wrong with the call, for the model to put right */
class Misfit extends Error {}

const wrong = (text: string): never => {
  throw new Misfit(`${text} Call ${FINISH} again.`);
};

const shapeText = (step: FlowStep): string =>
  !step.gives ? 'the whole result, as text' : 'list' in step.gives ? `a list; each entry has ${step.gives.list.join(', ')}` : `one of these words: ${step.gives.oneOf.join(', ')}`;

function parameters(step: FlowStep, check: boolean): Record<string, unknown> {
  const result = !step.gives
    ? { type: 'string', description: check ? 'What you looked at and what you found' : 'The whole result. The steps after this one get it word for word, and nothing else you wrote' }
    : 'list' in step.gives
      ? { type: 'array', description: `The result: ${shapeText(step)}`, items: { type: 'object', properties: Object.fromEntries(step.gives.list.map((f) => [f, { type: 'string' }])), required: step.gives.list } }
      : { type: 'string', enum: step.gives.oneOf, description: 'The result: one of these words' };
  return {
    type: 'object',
    properties: {
      outcome: { type: 'string', enum: ['done', 'stuck'], description: 'done: the step is done; stuck: it cannot be done, and `why` says so' },
      result,
      ...(check
        ? {
            approved: { type: 'boolean', description: 'true only when nothing has to be put right' },
            problems: { type: 'array', items: { type: 'string' }, description: 'Not approved: each problem on its own, with where it is and what would put it right' },
          }
        : {}),
      why: { type: 'string', description: 'Only with stuck: what is in the way, what you tried, and what you would need' },
    },
    required: ['outcome', ...(check ? ['approved'] : ['result'])],
  };
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : JSON.stringify(v, null, 2));

/** The result in the shape the step gives */
function shaped(step: FlowStep, given: unknown): { text: string; value?: unknown } {
  if (!step.gives) return { text: textOf(given) };
  if ('oneOf' in step.gives) {
    const said = textOf(given).replace(/^["'`]+|["'`.]+$/g, '').toLowerCase();
    const word = step.gives.oneOf.find((w) => w.toLowerCase() === said) ?? wrong(`The result must be ${shapeText(step)}. "${textOf(given).slice(0, 60)}" is none of them.`);
    return { text: word, value: word };
  }
  const fields = step.gives.list;
  let list = given;
  // (some models send the list as text)
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      /* said below */
    }
  }
  if (!Array.isArray(list)) return wrong(`The result must be ${shapeText(step)}. An empty list says that there is nothing.`);
  if (list.length > MAX_ENTRIES) wrong(`The list has ${list.length} entries; ${MAX_ENTRIES} at most.`);
  const value = list.map((entry: unknown, i) => {
    if (!isRecord(entry)) return wrong(`Entry ${i + 1} of the list must be an object with ${fields.join(', ')}.`);
    const keys = Object.keys(entry);
    const at = fields.map((f) => keys.find((k) => k === f) ?? keys.find((k) => k.toLowerCase() === f.toLowerCase()));
    const missing = fields.filter((_, n) => at[n] === undefined);
    if (missing.length) wrong(`Entry ${i + 1} of the list has no ${missing.join(' and no ')}. Every entry has ${fields.join(', ')}.`);
    return Object.fromEntries(fields.map((f, n) => [f, textOf(entry[at[n]!])]));
  });
  return { text: value.length ? numbered(value.map(entryText)) : '(The list is empty.)', value };
}

/** The call as what the step handed over; throws a Misfit that says what to put right */
function read(step: FlowStep, check: boolean, args: Args): Out {
  const outcome = String(args.outcome ?? '').trim().toLowerCase();
  if (outcome === 'stuck') {
    const why = textOf(args.why) || textOf(args.result);
    if (!why) wrong('Stuck needs `why`: what is in the way, what you tried, and what you would need.');
    return { text: why.slice(0, MAX_RESULT), stuck: true };
  }
  if (outcome !== 'done') wrong('outcome is "done" or "stuck".');
  const out: Out = check && !step.gives ? { text: textOf(args.result) } : shaped(step, args.result);
  if (out.text.length > MAX_RESULT) wrong(`The result has ${out.text.length} characters; ${MAX_RESULT} at most. Hand over what the next steps need.`);
  if (!check) return out.text ? out : wrong('The result is empty. The next step gets nothing else you wrote: put all of it in `result`.');
  const approved = args.approved === true || args.approved === 'true' ? true : args.approved === false || args.approved === 'false' ? false : wrong('approved is true or false.');
  const problems = (Array.isArray(args.problems) ? args.problems : args.problems ? [args.problems] : []).map(textOf).filter(Boolean);
  if (approved && problems.length) wrong('Approved with open problems is not approved. Say approved: false, or leave out what need not be put right.');
  if (!approved && !problems.length) wrong('Not approved needs `problems`: each one on its own, with where it is.');
  return { ...out, text: out.text || (approved ? 'Approved.' : 'Not approved.'), approved, ...(problems.length ? { problems } : {}) };
}

/**
 * The tool for one step. `check`: it judges another step's work. `hand` writes the result down, and throws when it
 * cannot; `look` comes before it: what the user's hooks find wrong with the result, or what is handed over in its place.
 */
export function finishTool(step: FlowStep, check: boolean, hand: (out: Out) => void, look: (out: Out, signal?: AbortSignal) => Promise<{ wrong: string } | Out>): Tool {
  let over = false;
  return {
    name: FINISH,
    description: `Ends this step of the flow and hands its result over (${check && !step.gives ? 'approved or not, and every problem' : shapeText(step)}). Call it once, when the work is done, or with outcome "stuck" when it cannot be done. Nothing else you write reaches the next steps.`,
    parameters: parameters(step, check),
    readOnly: true,
    checksArgs: true,
    async run(args: Args, ctx) {
      if (over) return { content: 'The step was handed over already. End your turn.', last: true };
      let out: Out;
      try {
        out = read(step, check, isRecord(args) ? args : {});
      } catch (err) {
        if (err instanceof Misfit) return { content: `Error: ${err.message}` };
        throw err;
      }
      if (!out.stuck) {
        const seen = await look(out, ctx.signal);
        if ('wrong' in seen) return { content: `Error: This was not handed over yet. A check of the user's found:\n${numbered([seen.wrong])}\n\nPut it right, then call ${FINISH} again with the whole result, not only what changed.` };
        out = seen;
      }
      hand(out);
      over = true;
      return { content: out.stuck ? 'Noted: a person will see why.' : 'Handed over.', last: true };
    },
  };
}
