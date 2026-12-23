// Voice input: the microphone button of the chat bar. A click records, another one (or ↵) ends the recording, and what was
// said is written where the caret is, to read and change before it is sent. Esc throws the recording away.
// The main process turns the recording into text (src/main/app/voice.ts) with the service chosen in Settings.

import { cleanError } from '../dom.js';
import { icon } from '../icons.js';
import { rpc } from '../rpc.js';

/** What speech models work with; the recording is mixed down to it, so it is small and any server can read it */
const RATE = 16_000;
/** Quieter than this at its loudest moment (of 1), a recording holds nothing that was said */
const SILENCE = 0.01;
const SHORTEST_S = 0.3;
const BARS = 5;

export type VoiceState = 'idle' | 'starting' | 'recording' | 'writing';

/** A mono 16-bit WAV file of `samples` (-1 to 1) */
export function wavFile(samples: Float32Array, rate = RATE): Uint8Array {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // one channel
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, 'data');
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => out.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, v)) * 0x7fff), true));
  return new Uint8Array(out.buffer);
}

/** `said` as it goes between `before` and `after`: apart from a word on either side */
export function spoken(said: string, before: string, after: string): string {
  const text = said.trim();
  if (!text) return '';
  return `${/\S$/.test(before) && !/[([{"'“‘/@#]$/.test(before) ? ' ' : ''}${text}${/^[\p{L}\p{N}]/u.test(after) ? ' ' : ''}`;
}

export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Why the browser gave no microphone, in plain words */
function micProblem(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === 'NotFoundError') return 'No microphone was found. Connect one, or choose it in System Settings → Sound.';
  if (name === 'NotAllowedError') return 'The microphone was not allowed.';
  if (name === 'NotReadableError') return 'The microphone could not be opened. Another app may be using it.';
  return cleanError(err);
}

/** The recording as mono samples at RATE */
async function samplesOf(chunks: Blob[]): Promise<Float32Array> {
  const data = await new Blob(chunks).arrayBuffer();
  if (!data.byteLength) return new Float32Array();
  const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(data);
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => (out[i] += v / audio.numberOfChannels));
  return out;
}

export interface VoiceInputDeps {
  button: HTMLButtonElement;
  /** Beside the button while it records: the level and the time */
  live: HTMLElement;
  inputEl: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
  /** A dialog or a menu is open: Esc is theirs */
  busyKeys(): boolean;
  failed(anchor: HTMLElement, message: string): void;
}

export interface VoiceInput {
  /** Shown once a service is chosen; turning it off ends a recording */
  setOn(on: boolean): void;
  /** What the button and ⌘⇧M do: record, or end the recording */
  toggle(): void;
}

export function createVoiceInput({ button, live, inputEl, sendBtn, busyKeys, failed }: VoiceInputDeps): VoiceInput {
  let state: VoiceState = 'idle';
  /** Counts the recordings: what an earlier one was still waiting for is dropped */
  let turn = 0;
  let off: (() => void) | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];

  live.innerHTML = `<span class="voice-bars" aria-hidden="true">${'<i></i>'.repeat(BARS)}</span><span class="voice-time"></span>`;
  const bars = [...live.querySelectorAll<HTMLElement>('.voice-bars i')];
  const time = live.querySelector<HTMLElement>('.voice-time')!;

  function show(next: VoiceState): void {
    state = next;
    button.dataset.state = next;
    live.hidden = next !== 'recording';
    button.innerHTML = next === 'recording' ? icon('stop') : next === 'idle' ? icon('mic') : '<span class="spinner sm"></span>';
    const label = { idle: 'Speak', starting: 'Starting the microphone', recording: 'Write what I said', writing: 'Writing what you said' }[next];
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(next === 'recording'));
    button.dataset.tip = label;
    if (next === 'idle' || next === 'recording') button.dataset.tipKbd = '⌘⇧M';
    else delete button.dataset.tipKbd;
  }

  /** The microphone is let go (its light goes out) and nothing keeps time any more */
  function release(): void {
    off?.();
    off = null;
    recorder = null;
  }

  /** The level bars and the clock, until the recording ends */
  function follow(stream: MediaStream, seconds: number): () => void {
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    audio.createMediaStreamSource(stream).connect(analyser);
    const wave = new Float32Array(analyser.fftSize);
    const levels = new Array<number>(BARS).fill(0);
    const from = performance.now();
    const tick = () => {
      const ms = performance.now() - from;
      time.textContent = clock(ms);
      analyser.getFloatTimeDomainData(wave);
      const loud = wave.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      levels.push(Math.min(1, Math.sqrt(loud)));
      levels.shift();
      bars.forEach((b, i) => b.style.setProperty('--level', levels[i].toFixed(2)));
      if (ms > seconds * 1000) void finish();
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => {
      window.clearInterval(timer);
      void audio.close().catch(() => undefined);
      for (const t of stream.getTracks()) t.stop();
    };
  }

  async function start(): Promise<void> {
    const mine = ++turn;
    show('starting');
    try {
      const { seconds } = await rpc('voice.start');
      if (mine !== turn) return;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      if (mine !== turn) return stream.getTracks().forEach((t) => t.stop());
      off = follow(stream, seconds);
      chunks = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      // The microphone was unplugged, or macOS took it away: what was said until then still counts
      stream.getAudioTracks()[0].onended = () => void finish();
      recorder.start(1000);
      show('recording');
    } catch (err) {
      if (mine !== turn) return;
      cancel();
      failed(button, micProblem(err));
    }
  }

  async function finish(): Promise<void> {
    if (state !== 'recording' || !recorder) return;
    const mine = turn;
    const ending = recorder;
    show('writing');
    try {
      await new Promise<void>((resolve) => {
        if (ending.state === 'inactive') return resolve();
        ending.onstop = () => resolve();
        ending.stop();
      });
      if (mine !== turn) return;
      release();
      const samples = await samplesOf(chunks);
      chunks = [];
      if (mine !== turn) return;
      const loud = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      // Nothing was said: sent anyway, a speech model makes words up
      if (samples.length < SHORTEST_S * RATE || loud < SILENCE) throw new Error('Nothing was heard. Check which microphone is chosen in System Settings → Sound.');
      const { text } = await rpc('voice.text', wavFile(samples));
      if (mine !== turn) return;
      show('idle');
      if (text) write(text);
      else failed(button, 'No words were heard.');
    } catch (err) {
      if (mine !== turn) return;
      cancel();
      failed(button, cleanError(err));
    }
  }

  /** Ends whatever is going on, and what it was going to write is dropped */
  function cancel(): void {
    turn++;
    if (recorder?.state === 'recording') recorder.stop();
    release();
    chunks = [];
    show('idle');
    void rpc('voice.stop').catch(() => undefined);
  }

  function write(said: string): void {
    const at = inputEl.selectionStart;
    const text = spoken(said, inputEl.value.slice(0, at), inputEl.value.slice(inputEl.selectionEnd));
    const el = document.activeElement;
    // The caret stays where the user went meanwhile (a search, the terminal); else the text is typed in, so ⌘Z takes it back
    if (!el || el === document.body || el === inputEl || el === button) {
      inputEl.focus();
      if (document.execCommand('insertText', false, text)) return;
    }
    inputEl.setRangeText(text, at, inputEl.selectionEnd, 'end');
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function toggle(): void {
    if (button.hidden) return;
    if (state === 'idle') void start();
    else if (state === 'recording') void finish();
    else cancel();
  }

  button.onclick = toggle;
  // While it records, ↵ and the send button end the recording, so nothing is sent without what was just said
  window.addEventListener(
    'keydown',
    (e) => {
      if (state === 'idle' || e.isComposing) return;
      const here = e.target === inputEl || e.target === button || e.target === document.body;
      if (!here || (e.key !== 'Escape' && !(e.key === 'Enter' && !e.shiftKey && e.target === inputEl)) || busyKeys()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === 'Escape') cancel();
      else void finish();
    },
    true,
  );
  sendBtn.addEventListener(
    'click',
    (e) => {
      if (state === 'idle' || sendBtn.classList.contains('stop')) return;
      e.stopImmediatePropagation();
      void finish();
    },
    true,
  );
  show('idle');

  return {
    toggle,
    setOn(on) {
      if (!on && state !== 'idle') cancel();
      button.hidden = !on;
    },
  };
}
