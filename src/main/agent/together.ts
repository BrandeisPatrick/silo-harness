// One card for several calls of the same reply (ApproveOptions.together): the calls of the reply at work, and what a
// person answered on such a card for those that had not asked yet. The answer holds for a call only while it asks for
// exactly what the card said of it: arguments a hook changed since ask by themselves.

import type { AnsweredFrom } from '../../shared/records';
import { readArgs } from './tool-args';
import type { ToolCall } from '../providers';

export interface Given {
  ok: boolean;
  from: AnsweredFrom;
}

export class Together {
  private calls: ToolCall[] = [];
  private readonly given = new Map<string, Given & { detail: string }>();

  /** A reply's calls begin */
  begin(calls: ToolCall[]): void {
    this.calls = calls;
    this.given.clear();
  }

  /** The calls of the same tool after this one that no card was answered for, with their arguments as the model wrote them */
  after(id: string): { id: string; args: unknown }[] {
    const at = this.calls.findIndex((c) => c.id === id);
    if (at < 0) return [];
    const { name } = this.calls[at].function;
    return this.calls.slice(at + 1).filter((c) => c.function.name === name && !this.given.has(c.id)).map((c) => ({ id: c.id, args: readArgs(c.function.arguments) }));
  }

  /** A person answered: `calls`, each with the detail the card showed */
  answered(calls: Record<string, string>, given: Given): void {
    for (const [id, detail] of Object.entries(calls)) this.given.set(id, { ...given, detail });
  }

  /** The answer the call has already, once */
  take(id: string | undefined, detail: string): Given | null {
    const was = id === undefined ? undefined : this.given.get(id);
    if (!was) return null;
    this.given.delete(id!);
    return was.detail === detail ? was : null;
  }
}
