// The forms of Customize → This project (docs/customize.md): what the project's settings.json says of the settings they
// have a field for, and a change to those. A value a project may not have is refused with the reason the file's own
// check gives (settings-file.ts), before anything is written.

import path from 'node:path';
import type { ProjectForm } from '../../shared/settings-info';
import type { AppConfig } from '../../shared/types';
import { isRecord } from '../platform';
import { type Analysis, getPath } from './settings-file';

/** The settings the forms have a field for */
const FIELDS = ['provider', 'portkey.model', 'ollama.model', 'permissionMode', 'permissions.ask', 'permissions.deny', 'tools.off', 'maxTurns', 'goalMaxChecks', 'theme', 'toolActivity'];

const pick = (from: unknown): Record<string, unknown> => Object.fromEntries(FIELDS.map((f) => [f, getPath((from ?? {}) as AppConfig, f)] as const).filter(([, v]) => v !== undefined));

/** `data`: what the file holds, `null` when it is not there or cannot be read; `own`: the config without it */
export function projectForm(folder: string, { info }: Analysis, data: Record<string, unknown> | null, own: AppConfig): ProjectForm {
  return {
    folder,
    file: info.path,
    state: !info.exists ? 'none' : info.error ? 'broken' : info.applied || info.trusted ? 'applied' : 'waits',
    ...(info.error ? { error: `${path.basename(info.path)} ${info.error}` } : {}),
    says: pick(data),
    yours: pick(own),
    services: isRecord(data?.providers) ? Object.keys(data.providers) : [],
  };
}

/** Puts the fields of `values` into `data`: null, '' and an empty list take one out, and the block that held it with its last one */
export function putFields(data: Record<string, unknown>, values: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(values)) {
    if (!FIELDS.includes(field)) throw new Error(`${field} has no field in this form.`);
    const [key, inner] = field.split('.');
    const gone = value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);
    if (!inner) {
      if (gone) delete data[key];
      else data[key] = value;
      continue;
    }
    const block = isRecord(data[key]) ? data[key] : {};
    if (gone) delete block[inner];
    else block[inner] = value;
    if (Object.keys(block).length) data[key] = block;
    else delete data[key];
  }
}

/** Why one of these fields would be skipped as the file is now, as a sentence; '' when all count */
export function whyNot({ info }: Analysis, fields: string[]): string {
  const bad = info.invalid.find((i) => fields.some((f) => i.key === f || i.key.startsWith(`${f}[`)));
  if (!bad) return '';
  const [first, rest] = [bad.message.charAt(0).toUpperCase(), bad.message.slice(1)];
  return bad.message.startsWith("a project's") ? `${first}${rest}.` : `${bad.key}: ${bad.message}.`;
}
