// Plan and artifact cards in the transcript: a card for each proposed plan (the newest keeps its buttons: Enter builds
// and Esc keeps planning while it is the last card) and one card per artifact, which an update refreshes in place. The
// cards themselves are plan.ts and tool-calls' artifacts.ts.

import type { AppConfig, ArtifactInfo, PermissionMode, PlanInfo, SiloHarnessApi } from '../../shared/types';
import { cardSeen, chatHasKeys, cleanError, isTextField } from '../dom.js';
import { createArtifactCard, type ArtifactAction, type ArtifactCard } from '../tool-calls/index.js';
import { cardShown, isMenuOpen, yesByKey } from '../widgets/index.js';
import { createPlanCard, type PlanCard, type PlanDecision } from './plan.js';

export interface CardsDeps {
  /** renderer.ts's shared state: `activePlan` is read and written on both sides, `config` is its config's accessor */
  state: { activePlan: PlanCard | null; config: AppConfig };
  oc: Pick<SiloHarnessApi, 'plan' | 'getConfig' | 'artifacts'>;
  inputEl: HTMLTextAreaElement;
  modeBtn: HTMLElement;
  slashMenu: HTMLElement;
  MODES: Record<'acceptEdits' | 'ask', { label: string }>;
  approvals: { pending(): unknown };
  /** The chat bar's placeholder while no run is going, and the usual one */
  setBasePlaceholder(text: string): void;
  DEFAULT_PLACEHOLDER: string;
  endAssistant(): void;
  finishThinking(): void;
  addNode(el: HTMLElement): void;
  running(): boolean;
  statusState(): string;
  setStatus(status: 'off'): void;
  currentMode(): PermissionMode;
  applyConfigToUi(): void;
  titleEditing(): boolean;
  showPaneTab(tab: 'browser'): void;
  dialogOpen(): boolean;
  composerEmpty(): boolean;
  composerHasContent(): boolean;
  showInlineError(anchor: HTMLElement, message: string): void;
}

/** The chat bar while a plan waits, and after "Keep planning" */
const PLAN_PLACEHOLDER = 'Say what to change, or press ⌘↵ to build';
const KEEP_PLACEHOLDER = 'What should change in the plan?';

export function createCards(deps: CardsDeps) {
  const { state, oc, inputEl, modeBtn, slashMenu, MODES, approvals, setBasePlaceholder, DEFAULT_PLACEHOLDER, endAssistant, finishThinking, addNode, running, statusState, setStatus, currentMode, applyConfigToUi, titleEditing, showPaneTab, dialogOpen, composerEmpty, composerHasContent, showInlineError } = deps;

  const planCards = new Map<string, PlanCard>();
  /** The usual placeholder again, unless a plan waits */
  const leavePlanPlaceholder = (): void => {
    if (!state.activePlan?.pending()) setBasePlaceholder(DEFAULT_PLACEHOLDER);
  };

  function addPlanCard(plan: PlanInfo, opts: { synthetic?: boolean; interactive?: boolean } = {}): PlanCard | null {
    if (!plan || typeof plan !== 'object' || !plan.id) return null;
    endAssistant();
    finishThinking();
    const existing = planCards.get(plan.id);
    if (existing) {
      existing.update(plan);
      return existing;
    }
    const interactive = opts.interactive ?? plan.status === 'proposed';
    if (interactive) state.activePlan?.retire();
    const card = createPlanCard(plan, {
      interactive,
      respond: (c, decision, btn, edited) => respondPlan(c, decision, btn, Boolean(opts.synthetic), edited),
      modeLabel: (d) => MODES[d === 'build-acceptEdits' ? 'acceptEdits' : 'ask'].label,
      refused: (d) => state.config?.managed?.modes[d === 'build-acceptEdits' ? 'acceptEdits' : 'ask'],
    });
    planCards.set(plan.id, card);
    if (interactive) state.activePlan = card;
    addNode(card.el);
    if (interactive) cardShown(card.el);
    if (card.pending() && plan.kind !== 'dream') setBasePlaceholder(PLAN_PLACEHOLDER);
    return card;
  }

  async function respondPlan(card: PlanCard, decision: PlanDecision, btn: HTMLElement, synthetic: boolean, edited?: string): Promise<boolean> {
    if (!synthetic) {
      try {
        await oc.plan.respond(card.plan.id, decision, edited);
      } catch (err) {
        showInlineError(btn, `Couldn't ${decision === 'keep' ? 'send the plan back' : 'start building'}: ${cleanError(err)}`);
        return false;
      }
    }
    if (card === state.activePlan && (statusState() === 'plan-ready' || statusState() === 'plan-wait')) setStatus('off');
    // The buttons go, and one of them or the plan's own field may have the focus
    if (!dialogOpen()) inputEl.focus();
    if (decision === 'keep') {
      setBasePlaceholder(KEEP_PLACEHOLDER);
      return true;
    }
    leavePlanPlaceholder();
    if (!synthetic && card.plan.kind !== 'dream') {
      // A dream's plan builds nothing: approving it applied its suggestions, and the mode stays as it was
      const before = currentMode();
      try {
        state.config = await oc.getConfig();
        applyConfigToUi();
      } catch {
        /* the chip catches up on the next config read */
      }
      if (currentMode() === 'plan' && before === 'plan') {
        // An older main process does not switch modes itself.
        showInlineError(modeBtn, 'Still in Plan mode. Switch modes to make changes.');
      }
    }
    return true;
  }

  // Artifact cards: one per artifact id; an update refreshes the existing card in place.
  const artifactCards = new Map<string, ArtifactCard>();

  function addArtifactCard(info: ArtifactInfo, opts: { updated?: boolean } = {}): ArtifactCard | null {
    if (!info || typeof info !== 'object' || !info.id) return null;
    const existing = artifactCards.get(info.id);
    if (existing) {
      const newer = Number(info.version) > Number(existing.info.version);
      existing.update(info, newer || Boolean(opts.updated));
      return existing;
    }
    endAssistant();
    finishThinking();
    const card = createArtifactCard(info, { act: artifactAction, updated: Boolean(opts.updated) || Number(info.version) > 1 });
    artifactCards.set(info.id, card);
    // In a block of cards like the ones under a reply (chat-cards.ts): the card keeps its width at the column's start
    const block = document.createElement('div');
    block.className = 'chat-cards';
    block.appendChild(card.el);
    addNode(block);
    return card;
  }

  const ARTIFACT_VERBS: Record<ArtifactAction, string> = { open: 'open', saveAs: 'save', reveal: 'reveal' };

  async function artifactAction(card: ArtifactCard, action: ArtifactAction, button: HTMLButtonElement): Promise<string | boolean> {
    const api = oc.artifacts;
    try {
      if (action === 'open') {
        await api.open(card.info.id);
        showPaneTab('browser');
        return true;
      }
      if (action === 'saveAs') {
        const saved = await api.saveAs(card.info.id);
        if (!saved) return false;
        button.dataset.tip = `Saved to ${saved}`;
        return 'Saved';
      }
      await api.reveal(card.info.id);
      return true;
    } catch (err) {
      showInlineError(button, `Couldn't ${ARTIFACT_VERBS[action]} the artifact: ${cleanError(err)}`);
      return false;
    }
  }

  /** True when nothing but quiet notices follows the card in the transcript. */
  function isLastCard(el: HTMLElement): boolean {
    if (!el.isConnected) return false;
    for (let n = el.nextElementSibling; n; n = n.nextElementSibling) {
      if (n.matches('.msg.user, .msg.assistant, .tool, .tool-group, .session-msg, .approval, .question-card, .plan-card, .artifact-card, .chat-cards, .thinking')) return false;
    }
    return true;
  }

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      if (!state.activePlan?.pending() || running() || approvals.pending()) return;
      // ⌘↵ builds, as it says yes on every card; a plain Enter never does. Esc keeps planning
      if ((e.metaKey || e.ctrlKey) !== (e.key === 'Enter') || e.altKey || e.shiftKey || e.isComposing) return;
      if (dialogOpen() || isMenuOpen() || !slashMenu.hidden || titleEditing()) return;
      const t = e.target as HTMLElement;
      if (!chatHasKeys(t)) return;
      const card = state.activePlan.el;
      // (in the field of a plan the user changes ⌘↵ builds that version)
      if (isTextField(t) && !(t === inputEl && composerEmpty()) && !(e.key === 'Enter' && card.contains(t))) return;
      if (composerHasContent()) return;
      if (!isLastCard(card) || !cardSeen(card)) return;
      // Esc never throws away what was changed on the card
      if (e.key === 'Escape' && state.activePlan.edited()) return;
      const what = e.key === 'Escape' ? 'yes' : yesByKey(e, card);
      if (what === 'pass') return;
      e.preventDefault();
      e.stopPropagation();
      if (what === 'nothing') return;
      void state.activePlan.decide(e.key === 'Enter' ? 'build-ask' : 'keep');
    },
    true,
  );

  return { planCards, addPlanCard, artifactCards, addArtifactCard, isLastCard, leavePlanPlaceholder };
}
