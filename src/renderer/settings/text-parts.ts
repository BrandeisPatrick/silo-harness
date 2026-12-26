// The editor of a skill or a flow: its file as text (docs/skills.md, docs/flows.md have the format). One of yours or the
// project's is changed in place; one of the app or a plugin is shown, to copy; a new one starts from a short text that
// works, and an imported one from what was picked. Main reads and saves the files.

import type { Brought, PartTarget } from '../../shared/part-files';
import { dirname, h } from '../dom.js';
import type { Whose } from '../widgets/index.js';
import type { Ctx } from './ctx.js';
import { formPanel, kept, projectField, whoseField } from './form.js';
import type { PartForm, PartsPage } from './parts-page.js';
import { button, type MenuItem, note } from './ui.js';

/** What the editor has to know of one in the list */
export interface TextPart {
  name: string;
  file: string;
  whose: Whose;
  /** The plugin it comes with */
  plugin?: string;
  /** In a space: yours in every space, which this one only reads */
  shared?: boolean;
}

export interface TextPartsOptions {
  /** The word for one, in sentences and ids */
  what: 'skill' | 'flow';
  /** What a new one starts from */
  starter: string;
  /** Under the text: how such a file is written */
  hint: string | (string | HTMLElement)[];
  /** What the text says as it stands, for the line under it, and what is wrong with it. `file`: the one it is of */
  look?(raw: string, folder: string, file?: string): Promise<{ says: string; wrong: string }>;
  /** `folder`: the project on screen when the form was opened, which is where a project's file is */
  read(name: string, folder: string): Promise<string>;
  /** Gives the name it has now */
  write(raw: string, to: PartTarget, folder: string): Promise<string>;
  bring(): Promise<Brought | null>;
  /** Reads the list and draws it again */
  reload(): Promise<void>;
  /** What to say of a change that was saved, or '' */
  changed?(was: string, now: string): Promise<string>;
  /** What stands above the text of one that is there */
  facts?(name: string): HTMLElement[];
  /** What starts one, for the chat bar ("/flow weekly "); '' for one that the user cannot start */
  starts(name: string): string;
}

/** What the editor of one is made of */
interface Opened {
  how: 'new' | 'edit' | 'read';
  part?: TextPart;
  /** The text it starts from: of the file, of the one it is a copy of, or of what was imported */
  raw: string;
  /** A copy of the one with this name */
  like?: string;
  brought?: Brought;
  folder: string;
}

/** One that was typed in, as it is kept over a reload */
interface Unsaved extends Opened {
  typed: { text: string; scope: 'user' | 'project' };
}

export interface TextParts {
  /** A click on a row */
  toggle(p: TextPart): void;
  /** New ⌄: a new one, and Import… */
  items(): MenuItem[];
  /** Once the list is there: one that was typed in before a reload or a quit comes back */
  restore(): Promise<void>;
}

/** The text with another name in its header */
const renamed = (raw: string, name: string): string => (/^name:.*$/m.test(raw) ? raw.replace(/^name:.*$/m, `name: ${name}`) : raw);
/** One of the app keeps its name, since yours goes before it; a plugin's loses the plugin's; another gets a new one */
const copyName = (p: TextPart): string => (p.whose === 'builtin' ? p.name : p.whose === 'plugin' ? p.name.split(':').pop()! : `${p.name.split(':').pop()}-copy`);
const listed = (files: string[]): string => (files.length > 6 ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more` : files.join(', '));

export function textParts(ctx: Ctx, page: PartsPage, o: TextPartsOptions): TextParts {
  /** The name of the one that was saved last */
  let saved = '';
  const unsaved = kept<Unsaved>(o.what);
  const here = (): string => ctx.config().workingDirectory;

  function build(from: Opened, typed?: Unsaved['typed']): PartForm {
    const { how, raw, like, brought, folder } = from;
    const its = how !== 'new' ? from.part! : null;
    const text = h('textarea', { class: 'sp-input sp-file-text', id: `${o.what}-form-text`, spellcheck: 'false', 'aria-label': its ? `The file of ${its.name}` : `The new ${o.what}`, 'aria-describedby': `${o.what}-form-hint` });
    text.value = typed?.text ?? raw;
    text.readOnly = how === 'read';
    const [says, wrong] = [note('', 'sp-file-says'), note('', 'error')];
    wrong.setAttribute('role', 'status');
    /** What is wrong is said of a text one has stopped typing in */
    let pause: ReturnType<typeof setTimeout> | undefined;
    const look = async (): Promise<void> => {
      const now = text.value;
      const got = await o.look!(now, folder, how === 'edit' ? its!.file : undefined).catch(() => ({ says: '', wrong: '' }));
      if (now !== text.value) return;
      says.textContent = got.says;
      says.hidden = !got.says;
      // (what is wrong with the saved one stands on its row)
      const news = its && now === raw ? '' : got.wrong;
      wrong.textContent = news;
      wrong.hidden = !news;
    };
    says.hidden = wrong.hidden = true;
    if (o.look) {
      void look();
      text.addEventListener('input', () => {
        clearTimeout(pause);
        pause = setTimeout(() => void look(), 700);
      });
    }
    let scope: 'user' | 'project' = its ? (its.whose === 'project' ? 'project' : 'user') : (typed?.scope ?? ctx.scope());
    const target = (): PartTarget => (how === 'edit' ? { edit: its!.name, was: raw } : { scope, ...(like ? { like } : {}), ...(brought?.id ? { brought: brought.id } : {}) });
    const box = formPanel(
      {
        label: its ? its.name : `New ${o.what}`,
        id: `${o.what}-form`,
        plain: Boolean(its),
        ...(how === 'read' ? {} : { save: how === 'edit' ? 'Save' : 'Create' }),
        aside: its
          ? [
              ...(o.starts(its.name) ? [button('Try it', () => void tryIt(box), { icon: 'play', aria: `Put ${o.starts(its.name).trim()} in the chat bar` })] : []),
              button('Copy', () => copy(its, raw), { icon: 'copy', aria: `Copy ${its.name}` }),
              button('Show file', () => void reveal(its), { icon: 'folder', aria: `Show the file of ${its.name}` }),
            ]
          : [],
        async onSave() {
          saved = await o.write(text.value, target(), folder);
          await o.reload();
          page.saved(saved);
          const news = how === 'edit' && folder === here() ? await o.changed?.(raw, text.value).catch(() => '') : '';
          if (news) page.say(news);
        },
        onCancel: () => page.close(),
        confirm: ctx.confirm,
        ...(how === 'read' ? {} : { draft: { keep: () => unsaved.set({ ...from, typed: { text: text.value, scope } }), drop: unsaved.drop, typed: Boolean(typed) } }),
      },
      ...(its ? [] : [h('div', { class: 'sp-form-title' }, `New ${o.what}`)]),
      ...(how === 'read' ? [note(its!.shared ? 'Yours in every space. Copy it to have one of this space alone, or change it outside this space.' : `Comes with ${its!.whose === 'plugin' ? `the plugin ${its!.plugin ?? its!.name.split(':')[0]}` : 'the app'}. Copy it to change it.`)] : []),
      ...(its ? (o.facts?.(its.name) ?? []) : []),
      text,
      ...(o.look ? [says, wrong] : []),
      h('p', { class: 'sp-note', id: `${o.what}-form-hint` }, ...[o.hint].flat()),
      ...(brought?.files.length ? [note(`Comes along: ${listed(brought.files)}.`)] : []),
      ...(!its ? [whoseField(scope, folder, (v) => (scope = v))] : how === 'edit' && scope === 'project' ? [projectField(folder)] : []),
    ) as PartForm;
    box.first = text;
    box.folder = folder;
    box.project = () => (scope === 'project' ? folder : undefined);
    return box;
  }

  const start = (raw: string, more?: { like?: string; brought?: Brought }) => page.open('', () => build({ how: 'new', raw, ...more, folder: here() }));
  const copy = (p: TextPart, raw: string) => void start(renamed(raw, copyName(p)), { like: p.name });

  /** What was typed is saved first: what starts is what is in the file */
  async function tryIt(box: PartForm): Promise<void> {
    let name = page.form()?.key ?? '';
    if (box.typed()) {
      const project = box.project?.() ?? here();
      if (!(await box.store())) return;
      // (the chat bar is that of another project by now: the page says where it is saved)
      if (project !== here()) return;
      name = saved;
    }
    ctx.askAgent(o.starts(name));
  }

  async function reveal(p: TextPart): Promise<void> {
    try {
      await window.oc.changes.openInEditor(dirname(p.file).replace(/\/$/, ''));
    } catch (err) {
      page.form()?.el.problem(`Couldn't show the folder: ${ctx.cleanError(err)}`);
    }
  }

  async function bring(): Promise<void> {
    // (what is typed in an open one is not thrown away, so no file is asked for either)
    if (page.form()?.el.typed()) return void start('');
    try {
      const got = await o.bring();
      if (got) await start(got.raw, { brought: got });
    } catch (err) {
      page.say(ctx.cleanError(err), true);
    }
  }

  return {
    toggle: (p) =>
      page.toggle(p.name, async () => {
        const folder = here();
        return build({ how: (p.whose === 'user' && !p.shared) || p.whose === 'project' ? 'edit' : 'read', raw: await o.read(p.name, folder), part: p, folder });
      }),
    async restore() {
      const left = page.form() ? null : unsaved.get();
      if (!left || (left.typed.scope === 'project' && left.folder !== here())) return;
      const { typed, ...from } = left;
      await page.open(from.how === 'edit' ? from.part!.name : '', () => build(from, typed), true);
    },
    items: () => [
      { label: `New ${o.what}…`, icon: 'file-plus', run: () => void start(o.starter) },
      { label: 'Import…', icon: 'download', run: () => void bring() },
    ],
  };
}
