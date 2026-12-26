// Plan card: a plan the model proposed in plan mode, with Build it / Build, accept edits / Keep planning. A dream's
// plan (kind 'dream') gathers its suggestions instead: Apply all / Keep planning, and approving it builds nothing.
// Edit makes the text a field: building then builds what it says.

import type { PlanInfo } from '../../shared/types';
import { escapeHtml } from '../dom.js';
import { icon } from '../icons.js';
import { renderMarkdown } from '../markdown.js';

export type PlanDecision = 'build-ask' | 'build-acceptEdits' | 'keep';

export interface PlanCard {
  el: HTMLElement;
  plan: PlanInfo;
  /** Proposed, interactive and not decided yet */
  pending(): boolean;
  /** Applies a newer copy of the plan (session_changed, a reloaded transcript) */
  update(plan: PlanInfo): void;
  decide(decision: PlanDecision): Promise<void>;
  /** The text in the open field, when the user changed it */
  edited(): string | undefined;
  /** Drops the buttons of a proposed plan that a newer plan replaced */
  retire(): void;
}

export interface PlanCardOptions {
  /** Only the newest proposed plan gets buttons (and the #plan-* ids) */
  interactive: boolean;
  /** Sends the decision, with the plan's text when the user changed it; resolves false when it failed (the buttons come back) */
  respond: (card: PlanCard, decision: PlanDecision, button: HTMLElement, edited?: string) => Promise<boolean>;
  /** Label of the permission mode a build decision switches to */
  modeLabel: (decision: Exclude<PlanDecision, 'keep'>) => string;
  /** Why an organisation does not allow that mode; undefined when it does */
  refused?: (decision: Exclude<PlanDecision, 'keep'>) => string | undefined;
}

const CHIP: Record<PlanInfo['status'], string> = { proposed: 'Proposed', approved: 'Approved', rejected: 'Sent back' };

export function createPlanCard(plan: PlanInfo, opts: PlanCardOptions): PlanCard {
  const el = document.createElement('div');
  el.className = 'plan-card';
  el.dataset.planId = plan.id;
  el.innerHTML =
    `<div class="plan-head"><span class="plan-icon">${icon('clipboard')}</span>` +
    `<div class="plan-heading"><div class="plan-kicker">${plan.kind === 'dream' ? 'Dream plan' : 'Plan'}</div><div class="plan-title"></div></div>` +
    `<span class="plan-chip"></span></div>` +
    `<div class="plan-body md"></div>` +
    `<div class="plan-foot"></div>`;
  const titleEl = el.querySelector<HTMLElement>('.plan-title')!;
  const chipEl = el.querySelector<HTMLElement>('.plan-chip')!;
  const bodyEl = el.querySelector<HTMLElement>('.plan-body')!;
  const footEl = el.querySelector<HTMLElement>('.plan-foot')!;
  let interactive = opts.interactive;
  let decided: PlanDecision | null = null;
  let inFlight = false;
  let renderedMarkdown: string | null = null;
  /** The field while the user edits the plan. What it holds comes back with the session (a switch, a reload). */
  let field: HTMLTextAreaElement | null = null;
  const kept = keptText(`oc.plan.${plan.id}`);

  const fit = () => {
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  };
  const edit = (text = card.plan.markdown) => {
    field = document.createElement('textarea');
    field.value = text;
    field.spellcheck = true;
    field.setAttribute('aria-label', 'The plan');
    field.oninput = () => {
      kept.set(field!.value === card.plan.markdown ? null : field!.value);
      fit();
    };
    const box = document.createElement('div');
    box.className = 'field';
    box.append(field);
    bodyEl.replaceChildren(box);
    requestAnimationFrame(fit);
    renderFoot();
  };
  const closeEdit = () => {
    kept.set(null);
    field = null;
    renderedMarkdown = null;
  };

  const statusLine = (ok: boolean | null, text: string) => {
    footEl.className = 'plan-foot plan-status';
    footEl.innerHTML = `<span class="${ok === null ? 'muted' : ok ? 'ok' : 'back'}">${icon(ok === null ? 'info' : ok ? 'check' : 'undo', 14)}</span><span>${escapeHtml(text)}</span>`;
  };

  const button = (id: string, label: string, cls: string, key?: string) =>
    `<button type="button" id="${id}" class="${cls}"><span>${escapeHtml(label)}</span>${key ? `<kbd>${key}</kbd>` : ''}</button>`;

  const dream = plan.kind === 'dream';
  const renderFoot = () => {
    const status = card.plan.status;
    if (decided) {
      if (decided === 'keep') statusLine(false, dream ? 'Sent back: answer below' : 'Sent back for changes');
      else statusLine(true, dream ? 'Approved · applied' : `Approved · building with ${opts.modeLabel(decided)}`);
      return;
    }
    if (status === 'approved') return statusLine(true, dream ? 'Approved · applied' : 'Approved');
    if (status === 'rejected') return statusLine(false, 'Sent back for changes');
    if (!interactive) return statusLine(null, 'Replaced by a newer plan');
    footEl.className = 'plan-foot plan-actions';
    if (dream) {
      footEl.innerHTML =
        button('plan-keep', 'Keep planning', 'btn', 'esc') +
        button('plan-build', 'Apply all', 'btn primary', '⌘↵');
      footEl.querySelector<HTMLButtonElement>('#plan-keep')!.onclick = () => void card.decide('keep');
      footEl.querySelector<HTMLButtonElement>('#plan-build')!.onclick = () => void card.decide('build-ask');
      return;
    }
    footEl.innerHTML =
      (field ? button('plan-cancel', 'Cancel', 'btn') : button('plan-edit', 'Edit', 'btn') + button('plan-keep', 'Keep planning', 'btn', 'esc')) +
      button('plan-build-accept', 'Build, accept edits', 'btn') +
      button('plan-build', 'Build it', 'btn primary', '⌘↵');
    if (field) {
      footEl.querySelector<HTMLButtonElement>('#plan-cancel')!.onclick = () => {
        closeEdit();
        render();
      };
    } else {
      footEl.querySelector<HTMLButtonElement>('#plan-keep')!.onclick = () => void card.decide('keep');
      footEl.querySelector<HTMLButtonElement>('#plan-edit')!.onclick = () => {
        edit();
        field!.focus({ preventScroll: true });
      };
    }
    footEl.querySelector<HTMLButtonElement>('#plan-build-accept')!.onclick = () => void card.decide('build-acceptEdits');
    footEl.querySelector<HTMLButtonElement>('#plan-build')!.onclick = () => void card.decide('build-ask');
    for (const [id, decision] of [['plan-build-accept', 'build-acceptEdits'], ['plan-build', 'build-ask']] as const) {
      const no = opts.refused?.(decision);
      if (!no) continue;
      const b = footEl.querySelector<HTMLButtonElement>(`#${id}`)!;
      b.disabled = true;
      b.title = no;
    }
  };

  const render = () => {
    const p = card.plan;
    // A decision made on this card wins over a stale copy from the main process.
    const status: PlanInfo['status'] = decided ? (decided === 'keep' ? 'rejected' : 'approved') : p.status;
    el.dataset.status = status;
    titleEl.textContent = p.title?.trim() || 'Plan';
    chipEl.className = `plan-chip ${status}`;
    chipEl.textContent = CHIP[status] ?? status;
    if (!field && renderedMarkdown !== p.markdown) {
      renderedMarkdown = p.markdown;
      bodyEl.innerHTML = renderMarkdown(p.markdown || '_The plan is empty._');
    }
    renderFoot();
  };

  const card: PlanCard = {
    el,
    plan,
    edited: () => (field && field.value.trim() && field.value.trim() !== card.plan.markdown ? field.value.trim() : undefined),
    pending: () => interactive && !decided && !inFlight && card.plan.status === 'proposed',
    update(next: PlanInfo) {
      if (next.id !== card.plan.id) return;
      card.plan = { ...card.plan, ...next };
      render();
    },
    async decide(decision: PlanDecision) {
      if (!interactive || decided || inFlight || card.plan.status !== 'proposed') return;
      const id = decision === 'keep' ? 'plan-keep' : decision === 'build-ask' ? 'plan-build' : 'plan-build-accept';
      const btn = footEl.querySelector<HTMLElement>(`#${id}`) ?? footEl;
      const edited = card.edited();
      inFlight = true;
      footEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.disabled = true));
      const ok = await opts.respond(card, decision, btn, edited);
      inFlight = false;
      if (!ok) {
        // (one with a title is not allowed)
        footEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => (b.disabled = Boolean(b.title)));
        return;
      }
      decided = decision;
      closeEdit();
      card.plan = { ...card.plan, status: decision === 'keep' ? 'rejected' : 'approved', ...(edited && decision !== 'keep' ? { markdown: edited } : {}) };
      render();
    },
    retire() {
      if (!interactive) return;
      interactive = false;
      render();
    },
  };
  render();
  if (interactive && !dream && plan.status === 'proposed' && kept.get()) edit(kept.get()!);
  return card;
}

/** Text that stays while the window does, under a key; null: gone */
function keptText(key: string): { get(): string | null; set(text: string | null): void } {
  return {
    get() {
      try {
        return sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(text) {
      try {
        if (text === null) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, text);
      } catch {
        /* storage is off: the field starts from the plan */
      }
    },
  };
}
