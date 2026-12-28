// What every section of the settings page gets from the page: the config and how to change it, the bridge (with
// the debug mock in front of it), the bound-field helpers and a few things that belong to the rest of the window.

import type { ManagedInfo, SettingOwner } from '../../shared/settings-info';
import type { AppConfig } from '../../shared/types';
import type { RpcMethods } from '../../shared/rpc';
import type { ConfirmOptions } from '../side-pane/index.js';
import type { Choice, Row, RowOptions } from './ui.js';
import type { Parsed, SectionId } from './model.js';
import type { ModPreviews } from '../mods/index.js';

export type Call = <K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>) => Promise<Awaited<ReturnType<RpcMethods[K]>>>;

/** A section's content. load() fetches its data each time the page opens; 'absent' hides the section. */
export interface Section {
  id: SectionId;
  el: HTMLElement;
  load?(): Promise<'ok' | 'absent'>;
  /** The config changed (from this page or elsewhere) */
  sync?(config: AppConfig): void;
  /** The page closed */
  closed?(): void;
  /** A section with tabs of its own (Mods): the tab on screen, and bringing one on screen (with a look previewed there) */
  tab?(): string;
  showTab?(tab: string, opts?: { preview?: string }): void;
  /** Before the page reveals an element of the section (a search hit, an openSettings target): show the tab it is on */
  uncover?(el: HTMLElement): void;
}

export interface FieldOptions extends RowOptions {
  field: string;
}

export interface Ctx {
  config(): AppConfig;
  call: Call;
  /** True when the error says the method does not exist in this app (the feature is absent) */
  isUnknown(err: unknown): boolean;
  cleanError(err: unknown): string;
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** Writes one config field; shows the tick or the problem at the row. False when it was not saved. */
  save(row: Row, field: string, value: unknown): Promise<boolean>;
  /** Writes several fields at once (the same rules) */
  savePatch(row: Row, patch: Partial<AppConfig>): Promise<boolean>;
  /** The window's config copy follows a config the main process returned */
  adopt(next: AppConfig): void;
  /** A settings.json file sets this field (its row is read-only here) */
  isOwned(field: string): boolean;
  /** Which settings.json sets this field (or one above it), or null */
  ownerOf(field: string): SettingOwner | null;
  /** The lock beside a control that `owner`'s file sets; a click shows that file */
  lock(owner: SettingOwner): HTMLButtonElement;
  /** What an organisation's managed settings hold on this copy; null where there are none */
  managed(): ManagedInfo | null;
  /** Greys a row's controls and says why, while the organisation does not allow what they do; null: as before */
  refuse(row: Row, why: string | null | undefined): void;
  /** Says at a row which plugin sets its field, for a row a section builds itself; `what`: when the row's name is not the field's ("Its model") */
  markPlugin(row: Row, field: string, what?: string): void;

  /** A switch for a boolean field, or for a field of two values: `values` names the one stored when on and when off (only the off one reads as off); `unset`: what an absent field means, off unless said */
  switchField(opts: FieldOptions & { invert?: boolean; unset?: boolean; values?: { on: string; off: string } }): Row;
  textField(opts: FieldOptions & { parse: (text: string) => Parsed<unknown>; format?: (v: unknown) => string; placeholder?: string; type?: 'text' | 'password' | 'number'; width?: number; mono?: boolean; inputId?: string; multiline?: boolean }): Row;
  selectField<T extends string | number>(opts: FieldOptions & { choices: Choice<T>[]; width?: number; read?: (v: unknown) => T; inputId?: string; onSaved?: (v: T) => void; refused?: () => Partial<Record<string, string>> }): Row;
  segField<T extends string | number>(opts: FieldOptions & { choices: Choice<T>[]; read?: (v: unknown) => T; onSaved?: (v: T) => void; refused?: () => Partial<Record<string, string>> }): Row;

  /** Brings a section on screen (clears the search), at one of its tabs, or at a row */
  show(id: SectionId, opts?: { row?: string; tab?: string }): void;
  /** Whom something new is for, to start with: what the page was opened with, else you */
  scope(): 'user' | 'project';
  /** Called by a section whose rows changed, so a running search sees them */
  refreshSearch(): void;

  /** Things that belong to the rest of the window */
  chooseFolder(): Promise<boolean>;
  openShortcuts(): void;
  currentSessionId(): string;
  /** Closes Settings and brings a session on screen */
  openSession(id: string): void;
  /** A session's title, when the window knows it */
  sessionTitle(id: string): string | undefined;
  /** Closes Settings and puts `text` in the composer, for the user to finish ("Make a chat bar look that …") */
  askAgent(text: string): void;
  /** Live previews of mod backgrounds, from the mod host (absent without one) */
  modPreviews?(): ModPreviews | null;
}
