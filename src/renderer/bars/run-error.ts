// Under the error that ended a run: buttons that put it right (the key, Ollama started or fetched, the address), try it
// again or take another model, and the code and address behind "Details". One message in one place: while it stands
// last in the conversation the connection banner stays away (connection.ts).

import type { ErrorHelp } from '../../shared/types';
import { icon } from '../icons.js';

export interface RunErrorActions {
  /** Starts it, or opens its page where it is not installed */
  startOllama(button: HTMLButtonElement): Promise<void>;
  /** Ollama can be started from here: on this machine, with a terminal to run it in */
  canStartOllama(): boolean;
  /** Settings, at the key, the address or the proxy */
  openSettings(fix: 'key' | 'address' | 'network'): void;
  tryAgain(): void;
  chooseModel(): void;
}

const START = 'Start Ollama';
const GET = 'Get Ollama';

/** Gives the message of a run's error its help; a message with nothing to add (a notice) stays as it is. */
export function addErrorHelp(el: HTMLElement, { details, fix }: ErrorHelp, on: RunErrorActions): void {
  if (!details && !fix) return;
  el.classList.add('run-error');
  const box = document.createElement('div');
  box.className = 'run-error-help';
  const buttons = document.createElement('div');
  buttons.className = 'run-error-buttons';
  const button = (label: string, act: (b: HTMLButtonElement) => void): HTMLButtonElement => {
    const b = Object.assign(document.createElement('button'), { type: 'button' as const, className: 'btn sm', textContent: label });
    b.onclick = () => act(b);
    buttons.append(b);
    return b;
  };
  if (fix === 'ollama' && on.canStartOllama()) button(START, (b) => void on.startOllama(b)).dataset.fix = 'ollama';
  else if (fix) button(fix === 'key' ? 'Change key' : 'Open settings', () => on.openSettings(fix === 'ollama' ? 'address' : fix));
  button('Try again', on.tryAgain);
  button('Use another model', on.chooseModel);
  box.append(buttons);
  if (details) {
    const more = document.createElement('details');
    more.className = 'run-error-details';
    more.innerHTML = `<summary><span class="tool-chevron">${icon('chevron-right')}</span>Details</summary><div></div>`;
    more.lastElementChild!.textContent = details;
    box.append(more);
  }
  el.append(box);
}

/** "Start Ollama" says that it starts, goes once Ollama answers, and is "Get Ollama" where there is none */
export function syncStart(messages: HTMLElement, ollama: { starting: boolean; answers: boolean; missing: boolean }): void {
  for (const b of messages.querySelectorAll<HTMLButtonElement>('.run-error button[data-fix="ollama"]')) {
    b.disabled = ollama.starting;
    b.textContent = ollama.missing ? GET : ollama.starting ? 'Starting Ollama…' : START;
    b.hidden = ollama.answers;
  }
}

/** The message the conversation ends with, when it is such an error: nothing was sent since */
function lastRunError(messages: HTMLElement): HTMLElement | null {
  for (let n = messages.lastElementChild; n instanceof HTMLElement; n = n.previousElementSibling) {
    if (n.classList.contains('run-error')) return n;
    if (n.classList.contains('msg') && n.classList.contains('user')) return null;
  }
  return null;
}
export const endsWithRunError = (messages: HTMLElement): boolean => lastRunError(messages) !== null;
