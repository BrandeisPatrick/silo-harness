// Settings → Models for a ChatGPT plan: the account in place of an API key (sign in, another account, sign out), a
// way to its usage, and, while no plan is in use, the offer to use one.

import type { ProviderView } from '../../shared/types';
import { chatGptSignIn, offersChatGpt } from '../bars/index.js';
import { h } from '../dom.js';
import { openChatGptUsage } from '../widgets/index.js';
import type { Ctx } from './ctx.js';
import { picker } from './picker.js';
import { button, row } from './ui.js';

const ANOTHER = '+';

export function chatGptRows(ctx: Ctx, o: { active: () => ProviderView; width: number; pair: (control: HTMLElement, ...side: HTMLElement[]) => HTMLElement }) {
  const mine = () => o.active().chatgpt;

  const accounts = picker({
    id: 'chatgpt-account',
    width: o.width,
    label: 'Account',
    list: () => ({ items: [...(mine()?.accounts ?? []).filter((a) => a.signedIn).map((a) => ({ value: a.id, label: a.label, note: a.id === mine()?.active ? 'In use' : '' })), { value: ANOTHER, label: 'Add another account…' }] }),
    onPick: (id) => {
      if (id === ANOTHER) void signIn(accountRow, true);
      else if (id !== mine()?.active) void change(() => ctx.call('chatgpt.use', id));
    },
  });
  const signInBtn = button('Continue with ChatGPT', () => void signIn(accountRow), { primary: true });
  const signOutBtn = button('Sign out', () => void signOut());
  const cancelBtn = button('Cancel', () => chatGptSignIn.cancel());
  const slot = h('span', { class: 'sp-account', style: `width:${o.width}px` }, accounts.el, signInBtn);
  const accountRow = row({ id: 'chatgpt-account', title: 'Account', keywords: 'chatgpt plan subscription sign in out openai account' }, o.pair(slot, signOutBtn, cancelBtn));
  const usageRow = row({ id: 'chatgpt-usage', title: 'Usage', desc: 'Your plan, or a limit for Silo.', keywords: 'chatgpt plan subscription limit credits' }, button('Manage usage', openChatGptUsage, { icon: 'external-link' }));

  const offerBtn = button('Continue with ChatGPT', () => void signIn(offerRow));
  const offerCancel = button('Cancel', () => chatGptSignIn.cancel());
  const offerRow = row({ id: 'chatgpt-offer', title: 'Use your ChatGPT plan', desc: 'Included in your plan or credits. No API key.', keywords: 'chatgpt plan subscription plus pro sign in openai' }, h('div', { class: 'sp-pair' }, offerCancel, offerBtn));

  async function signIn(where: typeof accountRow, another = false): Promise<void> {
    where.problem(null);
    try {
      await chatGptSignIn.start(ctx.confirm, another);
    } catch (err) {
      where.problem(ctx.cleanError(err));
    }
  }

  async function change(call: () => Promise<unknown>): Promise<void> {
    accountRow.problem(null);
    try {
      await call();
    } catch (err) {
      accountRow.problem(ctx.cleanError(err));
    }
  }

  const signOut = () =>
    change(async () => {
      signOutBtn.disabled = true;
      try {
        const { told } = await ctx.call('chatgpt.signOut');
        if (!told) accountRow.problem("Signed out here, but OpenAI couldn't be told. To be sure, disconnect Silo in ChatGPT's settings.");
      } finally {
        signOutBtn.disabled = false;
      }
    });

  function render(): void {
    const a = mine();
    const busy = chatGptSignIn.busy();
    const waiting = 'Waiting for your browser…';
    accountRow.el.hidden = usageRow.el.hidden = !a;
    offerRow.el.hidden = Boolean(a) || !offersChatGpt(ctx.config());
    offerBtn.textContent = busy ? waiting : 'Continue with ChatGPT';
    offerBtn.disabled = busy;
    offerCancel.hidden = !busy;
    if (!a) return;
    const known = a.accounts.find((x) => x.id === a.active);
    const signedIn = a.state === 'ready';
    accounts.el.hidden = !signedIn || busy;
    accounts.show(known?.label ?? '', { title: known?.label });
    signInBtn.hidden = signedIn && !busy;
    signInBtn.disabled = busy;
    signInBtn.textContent = busy ? waiting : a.state === 'not-allowed' ? 'Allow plan use' : 'Continue with ChatGPT';
    signOutBtn.hidden = busy || !(signedIn || a.state === 'not-allowed');
    cancelBtn.hidden = !busy;
    accountRow.setDesc(a.state === 'ended' ? 'The sign-in has ended.' : a.state === 'not-allowed' ? `${known?.label ?? 'Signed in'}: Silo may not use its plan yet.` : '');
    if (accounts.isOpen()) accounts.refresh();
  }
  chatGptSignIn.onChange(render);

  return { accountRow, usageRow, offerRow, render, close: () => accounts.close() };
}
