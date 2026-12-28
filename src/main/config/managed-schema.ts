// The JSON Schema of an organisation's managed settings (docs/managed-settings.schema.json is this, written out by
// `npm run schema`): settings.json's own, and the "policy" block that only these files may have.

import { PROMPT_PARTS } from '../workspace';
import { FEATURES } from './policy';
import type { UseKind } from './policy-lists';
import { settingsSchema } from './settings-file';

const SITE = 'https://brandeispatrick.github.io/silo-harness/managed-settings.schema.json';

const HOSTS = 'A host (api.example.com), every name under one (*.example.com), localhost, or * for all; a port may follow.';
const ENTRIES: Record<UseKind, [what: string, entry: string]> = {
  provider: ['Model services, by host.', HOSTS],
  model: ['Models, by id.', 'A model id, with * for any part of it: claude-*'],
  mcp: ['MCP servers, by address or command.', 'An address (https://mcp.example.com/*) or a command with its arguments (npx -y @example/server *). A variable that decides what it runs is refused unless it stands before the command: NODE_OPTIONS=* /opt/acme/server *.'],
  plugin: ['Plugins, by repository or by who signed them.', 'A repository (github.com/acme/tools, github.com/acme/*) or a folder (/opt/plugins/*).'],
  hook: ["Hooks of anybody else, by address or command. The organisation's own always run.", 'An address (https://hooks.example.com/*) or a command with its arguments (/opt/acme/check *). A command that uses the shell (; | $ …) is matched by its whole text. A variable that decides what it runs is refused unless it stands before the command.'],
  web: ['Websites, by host: the Browser pane, web pages the agent reads, and commands in the sandbox.', HOSTS],
};

const SIGNER = 'A name under plugins.keys of these files, not what a marketplace calls its own.';
const SIGNED = {
  type: 'object',
  additionalProperties: false,
  required: ['signedBy'],
  properties: { signedBy: { type: 'string', minLength: 1, description: SIGNER } },
  description: 'A plugin signed with one of the keys of that name, wherever it is from. It is looked at once the plugin is fetched.',
};

function policySchema(): Record<string, unknown> {
  const list = (kind: string, description: string, entry: string) => {
    const text = { type: 'string', minLength: 1, description: entry };
    return { type: 'array', items: kind === 'plugin' ? { anyOf: [text, SIGNED] } : text, description };
  };
  const flag = (description: string) => ({ type: 'boolean', description });
  const block = (description: string, properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, description, properties });
  return block('What is not allowed on this copy, whatever anybody sets. An entry here that cannot be read counts as a lock that is on.', {
    allowedModes: { type: 'array', items: { enum: ['plan', 'ask', 'acceptEdits', 'auto', 'bypass'] }, description: 'The permission modes there are. A session in another one goes on in the nearest stricter one.' },
    managedRulesOnly: flag("Only this file's allow rules count, and an approval card offers no lasting yes. Rules that ask or refuse hold whoever wrote them."),
    managedHooksOnly: flag("Only this file's hooks run."),
    sandboxRequired: flag("Auto mode's commands run in the shell sandbox or not at all."),
    minimumVersion: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+', description: 'No run starts in an older version of the app.' },
    features: block('false turns a part of the app off.', Object.fromEntries(Object.entries(FEATURES).map(([f, name]) => [f, flag(`false: no ${name.replace(/^the /, '')}`)]))),
    use: block(
      'What may be used. No list: everything. An allow list closes the rest, and deny wins over it.',
      Object.fromEntries(Object.entries(ENTRIES).map(([kind, [what, entry]]) => [kind, block(what, { allow: list(kind, 'Only these.', entry), deny: list(kind, 'Never these.', entry) })])),
    ),
  });
}

function pluginsSchema(): Record<string, unknown> {
  const text = (description: string) => ({ type: 'string', minLength: 1, description });
  return {
    type: 'object',
    additionalProperties: false,
    description: 'The plugins everybody has, and the keys plugins are known by.',
    properties: {
      required: {
        type: 'array',
        description: 'Installed at the next start and by silo plugin update. Nobody here can switch one off or remove it.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['source'],
          properties: {
            source: text('A repository (acme/tools, https://git.acme.com/tools/silo, git@git.acme.com:tools/silo.git), a link to a folder in one, or a folder of this computer.'),
            ref: text("Its branch, tag or commit. Without it, the repository's own default."),
            name: text('Which plugin, when the repository holds several (a marketplace).'),
            signedBy: text(`Who must have signed it. ${SIGNER}`),
            agreed: { type: 'array', items: text('A setting, as silo plugin agree names it: permissions.allow, providers.acme'), description: "What it changes of a person's settings that would otherwise wait for their yes, also after an update. Anything else asks them as usual." },
          },
        },
      },
      keys: {
        type: 'object',
        description: 'Whose key is whose: under a name of yours the public key that silo plugin sign prints, or a list while a new one takes the place of an old one. The names are what signedBy takes.',
        additionalProperties: { anyOf: [text('A public key.'), { type: 'array', items: text('A public key.') }] },
      },
      failClosed: { type: 'boolean', description: 'true: no run starts while one of them is not in use. By itself, the app says what is missing and goes on.' },
    },
  };
}

/** settings.json's `prompt`, with what is different here */
function promptSchema(own: { properties: Record<string, object> }): Record<string, unknown> {
  const parts = Object.keys(PROMPT_PARTS).join(', ');
  return {
    ...own,
    properties: {
      ...own.properties,
      replace: { ...own.properties.replace, description: `Parts of the system prompt in your words, over everybody else's, by their names (${parts}): the text, or a file beside this one: ./permissions.md. Only root may be able to write it.` },
      off: { ...own.properties.off, description: 'Parts of the system prompt that are left out, by the same names.' },
      append: { ...own.properties.append, description: "Text for the end of the system prompt, after the person's and the project's." },
    },
  };
}

export function managedSchema(): Record<string, unknown> {
  const own = settingsSchema() as { properties: Record<string, unknown> };
  return {
    ...own,
    $id: SITE,
    title: 'Silo Harness managed-settings.json',
    description: "An organisation's settings for Silo Harness, over everybody else's: /Library/Application Support/Silo Harness/managed-settings.json on a Mac, /etc/silo-harness/managed-settings.json on Linux. See https://github.com/BrandeisPatrick/silo-harness/blob/main/docs/enterprise.md",
    properties: { ...own.properties, prompt: promptSchema(own.properties.prompt as Parameters<typeof promptSchema>[0]), plugins: pluginsSchema(), policy: policySchema() },
  };
}
