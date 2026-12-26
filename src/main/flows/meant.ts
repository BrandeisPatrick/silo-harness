// What a line of a flow file was meant to be: a setting written without its colon ("- a person signs"), which would be
// read as words for an agent, and what a slash command fills in ($ARGUMENTS, $1) and a flow does not. Pure.

/** A program to run, in "- run npm test"; "- Run the tests and note what fails" is a text */
const PROGRAM = /^(?:\.{1,2}\/\S+|[\w-]+\.sh|npm|pnpm|yarn|bun|npx|node|python3?|pytest|uv|make|just|cargo|go|git|gh|docker|bash|sh|swift|gradle|\.\/gradlew|mvn|ruby|rake|php|composer|dotnet|terraform|kubectl)(?:\s|$)/;
const ACCESS = /^(?:only )?(look|run commands|change files|act outside)$/i;
const MAX_WORDS = 14;

/**
 * The setting a dash line right under a heading was meant as ("agent: reviewer"), or null when it is a line of the
 * step's text. `steps`: the names there are, since "each … in" and "back to" say something only with one of them
 */
export function meantSetting(line: string, steps: readonly string[]): string | null {
  const whole = line.trim().replace(/[.;,]+$/, '').replace(/\s+/g, ' ');
  // "(mriedel, jdoe)" at the end: the accounts that may sign as this person
  const [, text, accounts] = /^(.*?)( \([^()]*\))?$/.exec(whole)!;
  const signs = (who: string): string => `person: ${who}${accounts ?? ''}`;
  if (accounts && !/^(?:(?:(?:a|the|one) )?(?:person|human|somebody|someone)\b|(?:signed|approved) by )/i.test(text)) return null;
  if (!text || text.split(' ').length > MAX_WORDS) return null;
  const step = (name: string | undefined): string | undefined => steps.find((s) => s.toLowerCase() === name?.trim().toLowerCase());
  const got = (re: RegExp) => re.exec(text);
  let m: RegExpExecArray | null;
  // A person: "a person signs", "signed by the head of sales", "person head of sales"
  if (got(/^(?:(?:a|the|one) )?(?:person|human|somebody|someone)(?: (?:must|has to|should|will))? (?:signs?|approves?|decides?|signs? off)\b/i)) return signs('you');
  if ((m = got(/^(?:signed|approved) by (?:(?:a|the) )?(.{1,60})$/i))) return signs(/^(?:person|human|user|me)$/i.test(m[1]) ? 'you' : m[1]);
  if ((m = got(/^person(?: (\S+(?: \S+){0,3}))?$/i))) return signs(m[1] ?? 'you');
  if (got(/^(?:a |the )?(?:person|human)$/i)) return signs('you');
  // Who may not sign, by the step they signed: "other than Check", "not the person who signed Check"
  const signer = String.raw`(?:who(?:ever)?|the (?:one|person|account) (?:who|that))(?: has)? signed `;
  if ((m = got(new RegExp(`^(?:(?:signed )?(?:by )?(?:some(?:body|one) |a person )?other than (?:${signer})?|not (?:signed )?(?:by )?${signer})(.+)$`, 'i'))) && step(m[1])) return `other than: ${step(m[1])}`;
  // An agent by its name: "agent reviewer", "the reviewer agent"
  if ((m = got(/^agent(?: ([\w:-]+))?$/i)) || (m = got(/^(?:(?:an?|the) )?([\w:-]+) agent$/i))) return `agent: ${m[1] ?? 'the name of one'}`;
  if ((m = got(/^(?:it )?gets(?: (.+))?$/i))) return `gets: ${m[1] ?? 'the step it reads'}`;
  if ((m = got(/^(?:it )?gives (.+)$/i))) return `gives: ${m[1].replace(/^an? (?=list of |one of )/i, '')}`;
  if ((m = got(/^(?:it )?(?:may|can) (.+)$/i)) && ACCESS.test(m[1])) return `may: ${ACCESS.exec(m[1])![1].toLowerCase()}`;
  if ((m = got(/^model (\S+)$/i))) return `model: ${m[1]}`;
  if ((m = got(/^(?:for )?each (\S+) in (.+?)(,? at most \d+)?$/i)) && step(m[2])) return `each: ${m[1]} in ${step(m[2])}${m[3] ?? ', at most 30'}`;
  if ((m = got(/^(?:if .*)?\b(?:goes |go )?back to (.+?)(,? at most \d+(?: times?)?)?$/i)) && step(m[1])) return `if not approved: back to ${step(m[1])}${m[2] ?? ', at most 3 times'}`;
  if (got(/^if not (?:approved|ok)\b/i)) return 'if not approved: back to the step that puts it right, at most 3 times';
  if ((m = got(/^only if (.+?) is (.+)$/i)) && step(m[1])) return `only if: ${step(m[1])} is ${m[2]}`;
  if ((m = got(/^(?:runs?) (.+)$/i)) && PROGRAM.test(m[1]) && !/ (?:and|then|to|until|on|in|for|with) /i.test(m[1])) return `run: ${m[1]}`;
  return null;
}

/** What a slash command fills in, in a text or a command of a flow; '' for none. $1 in code or as money is itself */
export function slashWord(line: string, command = false): string {
  const all = /\$ARGUMENTS\b|\$\{ARGUMENTS\}/.exec(line);
  if (all) return all[0];
  // (in a command it is empty but in single quotes, where it is awk's)
  const plain = command ? line.replace(/'[^']*'/g, '') : line.replace(/`[^`]*`/g, '');
  if (!command && /(?:cost|price|budget|limit|spend|spent|under|over|below|above|than|about|most|least|pay|worth|fee)\w*(?: \w+)? \$\d/i.test(plain)) return '';
  return /(?<![\w$\\])\$[1-9](?![\d\w]|[.,]\d| ?(?:k|m|million|billion|per|a|an|each|USD|or)\b|\/)/.exec(plain)?.[0] ?? '';
}
