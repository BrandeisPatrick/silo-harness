// What the user answered to the agent's questions (ask_user): each question in grey with the answer in black, in the
// conversation for good. It is the record of a decision, so it is no tool row and folds into nothing; while the card
// waits it is not there yet.

import { escapeHtml } from '../dom.js';
import { asArgs } from './labels.js';
import { answerHtml, answersFromResult, questionsOf } from './questions.js';
import { createToolCard, type ToolCard } from './tool-card.js';

export function createAnswers(rawArgs: unknown): ToolCard {
  const args = asArgs(rawArgs);
  const questions = questionsOf(args);
  // (a ToolCard's element is a row that opens; this one has nothing to open)
  const el = document.createElement('div') as HTMLElement as HTMLDetailsElement;
  el.className = 'answers';
  el.hidden = true;
  const card: ToolCard = {
    el,
    name: 'ask_user',
    args,
    running: true,
    outcome: 'running',
    finish(res) {
      if (!card.running) return;
      card.running = false;
      card.outcome = 'ok';
      el.hidden = false;
      // (the run was stopped, or the app closed, while they waited: the questions stay, without an answer)
      const open = /^Not answered\./.test(res.result.trim());
      const skipped = open || /^The user skipped/.test(res.result.trim());
      const answers = answersFromResult(questions, res.result);
      if (!answers && !skipped) {
        // Nobody was asked: the call failed, and its row says why
        const row = createToolCard('ask_user', rawArgs);
        row.finish(res);
        card.outcome = row.outcome;
        el.append(row.el);
        return;
      }
      el.innerHTML = questions
        .map((q, i) => `<div class="qa"><div class="qa-q">${escapeHtml(q.question || q.header)}</div><div class="qa-a">${answers ? answerHtml(answers[i]) : `<span class="qa-none">${open ? 'Not answered' : 'Skipped'}</span>`}</div></div>`)
        .join('');
    },
    interrupt() {
      card.running = false;
      card.outcome = 'interrupted';
    },
    noteApproval() {},
    noteDecision() {},
  };
  return card;
}
