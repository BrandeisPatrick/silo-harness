import type { ErrorObject, ValidateFunction } from 'ajv';
import type { Tool } from './types';

// The answer of a run without the window that a program reads (`silo run --schema`): the model gives it by calling a
// tool whose arguments have the shape that was asked for, and one that does not fit goes back to it with what is wrong.

type Schema = Record<string, unknown>;

export const GIVE_ANSWER = 'give_answer';
/** The argument that holds the answer when the schema is not an object's: a tool's arguments always are */
const WRAPPED = 'answer';
const MAX_PROBLEMS = 8;

export interface AnswerTool {
  tool: Tool;
  /** The last answer that fits, once there is one */
  given(): { value: unknown } | null;
}

type AjvClass = new (o: object) => import('ajv').default;
/** Loaded only when a schema is checked */
const load = (id: 'ajv' | 'ajv/dist/2020'): AjvClass => (require(id) as { default: never }).default;

/** What is wrong with a JSON schema a mod wrote (null: nothing). It is held against the rules for schemas, never made into code. */
export function schemaProblem(schema: Schema): string | null {
  const { $schema: _said, ...rest } = schema;
  let first: string | null = null;
  for (const id of ['ajv/dist/2020', 'ajv'] as const) {
    const ajv = new (load(id))({ strict: false, logger: false });
    if (ajv.validateSchema(rest)) return null;
    first ??= ajv.errorsText(ajv.errors, { dataVar: 'schema' });
  }
  return first;
}

/** The check of a JSON schema (draft 2020-12, 2019-09 or 7). Throws what is wrong with the schema. */
function compile(schema: Schema): ValidateFunction {
  const { $schema, ...rest } = schema;
  const said = String($schema ?? '');
  const with2020 = (): ValidateFunction => make(load('ajv/dist/2020'));
  const with7 = (): ValidateFunction => make(load('ajv'));
  function make(Ajv: AjvClass): ValidateFunction {
    // (a keyword or a format it does not know is a note for the model, not an error)
    const ajv = new Ajv({ allErrors: true, strict: false, logger: false });
    (require('ajv-formats') as { default: (a: unknown) => void }).default(ajv);
    return ajv.compile(rest);
  }
  if (/draft-0\d/.test(said)) return with7();
  try {
    return with2020();
  } catch (err) {
    // A list of `items` is draft 7's way to write a tuple; without $schema both are meant
    if (said) throw err;
    try {
      return with7();
    } catch {
      throw err;
    }
  }
}

/** "items/0/line must be integer", as the model reads it */
function problem(e: ErrorObject): string {
  const at = e.instancePath.slice(1) || 'the answer';
  const more = e.params as Record<string, unknown>;
  if (e.keyword === 'additionalProperties') return `${at} has a field the schema does not: ${String(more.additionalProperty)}`;
  if (e.keyword === 'enum') return `${at} must be one of ${JSON.stringify(more.allowedValues)}`;
  if (e.keyword === 'const') return `${at} must be ${JSON.stringify(more.allowedValue)}`;
  return `${at} ${e.message ?? 'does not fit'}`;
}

/** The tool for this schema. Throws, with why, when it is not a JSON schema this can check. */
export function answerTool(schema: unknown): AnswerTool {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('a JSON schema is an object, like {"type": "object", "properties": {…}}');
  const s = schema as Schema;
  const fits = compile(s);
  const isObject = s.type === 'object' && !s.$ref && !s.anyOf && !s.oneOf && !s.allOf;
  const { $schema: _draft, $id: _id, $defs, definitions, ...shape } = s;
  const shared = { ...($defs ? { $defs } : {}), ...(definitions ? { definitions } : {}) };
  let given: { value: unknown } | null = null;
  return {
    given: () => given,
    tool: {
      name: GIVE_ANSWER,
      description: 'Give the answer of this run, in the shape its arguments have. Call it once, when the work is done: a program reads what you put here, and nothing else you write.',
      parameters: isObject ? { ...shape, ...shared } : { type: 'object', properties: { [WRAPPED]: shape }, required: [WRAPPED], ...shared },
      readOnly: true,
      checksArgs: true,
      async run(args: Schema) {
        const value = isObject ? args : args[WRAPPED];
        if (value === undefined) throw new Error(`Put the answer in "${WRAPPED}".`);
        if (!fits(value)) {
          const all = [...new Set((fits.errors ?? []).map(problem))];
          throw new Error(['The answer does not fit its schema:', ...all.slice(0, MAX_PROBLEMS).map((p) => `- ${p}`), ...(all.length > MAX_PROBLEMS ? [`…and ${all.length - MAX_PROBLEMS} more`] : []), `Call ${GIVE_ANSWER} again with all of it corrected.`].join('\n'));
        }
        given = { value };
        return { content: 'The answer is in. End your turn with the word "Done."; a later call would replace the answer.' };
      },
    },
  };
}

/** What the agent is told of it, in the notes of the session */
export const ANSWER_NOTE = [
  '## The answer',
  `A program reads this run's answer, so it has a fixed shape: when the work is done, call ${GIVE_ANSWER} once with all of it. Text you write is not part of the answer.`,
  'Put in only what you found to be so. Where the shape asks for something you could not find out, use what it allows for that (null, an empty list, a field left out) and never a made-up value.',
].join('\n');

/** The message when the agent ended without it */
export const ANSWER_MISSING = `[Sent by the app, not typed by the user.]\nThe answer is missing: call ${GIVE_ANSWER} now with what you have, in the shape its arguments ask for.`;
