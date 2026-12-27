// Live check of voice input in the real window: off by default, turned on in Settings → General, then a recording from
// Chromium's stand-in microphone (a sound file) becomes text in the message box; Esc, ↵, silence, a refusal, and who
// else may have the microphone. The service is the stand-in server. The rest: test/voice.js.
// Run: npm run build && node test/live/voice.js [screenshot-dir]      (as root on Linux: SILO_LIVE_ARGS=--no-sandbox)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, checker, until, evalAt } = require('./rig.js');

/** 4 seconds of something like speech (or of nothing), as a WAV file the stand-in microphone plays over and over */
function sound(file, loud) {
  const rate = 48000;
  const n = rate * 4;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; loud && i < n; i++) {
    const t = i / rate;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 3.1 * t)) * (0.4 + 0.6 * Math.abs(Math.sin(2 * Math.PI * 0.7 * t)));
    b.writeInt16LE(Math.round(20000 * syllable * (0.6 * Math.sin(2 * Math.PI * 180 * t) + 0.4 * Math.sin(2 * Math.PI * 740 * t))), 44 + i * 2);
  }
  fs.writeFileSync(file, b);
  return file;
}

/** macOS asks the user about the microphone, in a dialog of its own that nobody here answers: this says yes for them */
const inspectPort = 20000 + Math.floor(Math.random() * 20000);
const allowed = async () => {
  if (process.platform !== 'darwin') return;
  const [target] = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json();
  await evalAt(target.webSocketDebuggerUrl, `(() => { const s = process.mainModule.require('electron').systemPreferences; s.getMediaAccessStatus = () => 'granted'; s.askForMediaAccess = async () => true; return s.getMediaAccessStatus('microphone'); })()`);
};
const mics = (file) => [`--inspect=${inspectPort}`, ...(process.env.SILO_LIVE_ARGS ?? '').split(' ').filter(Boolean), '--use-fake-device-for-media-stream', '--disable-features=AudioServiceSandbox', `--use-file-for-fake-audio-capture=${file}`];

(async () => {
  const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'oa-live-shots-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-voice-'));
  const { check, done } = checker();
  let app;
  try {
    app = await launch({ mock: true, size: { width: 1100, height: 760 }, args: mics(sound(path.join(tmp, 'speech.wav'), true)) });
    await allowed();
    const { state } = app.mock;
    state.said = [];
    const recordings = () => state.requests.filter((r) => r.url === '/v1/audio/transcriptions');
    const shown = (sel) => app.evaluate(`Boolean(document.querySelector('${sel}')?.offsetParent)`);
    const now = () => app.evaluate(`document.querySelector('#voice-btn').dataset.state`);
    const is = (s) => until(async () => (await now()) === s, 8000);
    const value = () => app.evaluate(`document.querySelector('#input').value`);
    const error = () => app.evaluate(`document.querySelector('.inline-error')?.textContent ?? ''`);
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));

    check('off to start with: no microphone in the chat bar', !(await shown('#voice-btn')));
    check('… and the page cannot have the microphone', (await app.evaluate(`navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', (e) => e.name)`)) === 'NotAllowedError');

    await app.evaluate(`window.__oc_debug.settings.open('voice-provider')`);
    await until(() => app.evaluate(`document.querySelector('#voice-provider')?.options.length > 1`));
    check('Settings lists the services that are ready; the model shows once one is chosen', (await app.evaluate(`[...document.querySelector('#voice-provider').options].map((o) => o.textContent).join('|')`)) === 'Off|Gateway' && !(await shown('#sp-row-voice-model')), await app.evaluate(`[...document.querySelector('#voice-provider').options].map((o) => o.textContent)`));
    await app.evaluate(`(() => { const s = document.querySelector('#voice-provider'); s.value = 'portkey'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await until(() => shown('#sp-row-voice-model'));
    check('… says where the recordings go, and names the usual model', /What you say is sent to Gateway to become text/.test(await app.text('#sp-row-voice-provider')) && (await app.evaluate(`document.querySelector('#voice-model').placeholder`)) === 'gpt-transcribe', await app.text('#sp-row-voice-provider'));
    await app.evaluate(`document.activeElement?.blur()`);
    await app.screenshotThemes(path.join(shots, 'voice-settings'));
    await app.evaluate(`document.querySelector('#settings-close').click()`);
    await until(() => shown('#voice-btn'));
    check('the microphone is in the chat bar, by the send button', await app.evaluate(`document.querySelector('#voice-btn').nextElementSibling.id === 'send-btn'`));
    await app.screenshotThemes(path.join(shots, 'voice-ready'));

    // ---------- Speak, then read it ----------
    await app.fill('#input', 'Two things.');
    let let_go;
    state.said.push({ text: 'Fix the failing date test, then run the whole suite.', held: new Promise((r) => (let_go = r)) });
    await app.realClick(`document.querySelector('#voice-btn')`);
    await is('recording');
    await pause(1600);
    const live = await app.evaluate(`({ time: document.querySelector('.voice-time').textContent, levels: [...document.querySelectorAll('.voice-bars i')].map((b) => Number(b.style.getPropertyValue('--level'))) })`);
    check('it records: the time runs and the bars follow the sound', /^0:0[1-3]$/.test(live.time) && Math.max(...live.levels) > 0.2, live);
    await app.screenshotThemes(path.join(shots, 'voice-recording'));
    await app.realClick(`document.querySelector('#voice-btn')`);
    await is('writing');
    await until(() => recordings().length === 1);
    check('a second click ends it: it waits for the text', (await shown('#voice-btn .spinner')) && !(await shown('#voice-live')));
    let_go();
    await is('idle');
    check('what was said stands after what was typed, not sent', (await value()) === 'Two things. Fix the failing date test, then run the whole suite.' && (await app.count('.msg.user')) === 0, await value());
    await app.screenshotThemes(path.join(shots, 'voice-written'));
    const { file } = recordings()[0].payload;
    let peak = 0;
    for (let i = 44; i + 1 < file.bytes.length; i += 2) peak = Math.max(peak, Math.abs(file.bytes.readInt16LE(i)));
    const seconds = (file.bytes.length - 44) / 32000;
    check('the recording: 16 kHz, as long as it took, with the sound in it', file.bytes.readUInt32LE(24) === 16000 && seconds > 1.2 && seconds < 12 && peak > 3000, { seconds, peak });
    await app.evaluate(`document.execCommand('undo')`);
    check('Undo takes it back', (await value()) === 'Two things.', await value());

    // ---------- Keys ----------
    await app.fill('#input', '');
    await app.key('m', { meta: true, shift: true });
    await is('recording');
    await pause(700);
    await app.key('Escape');
    await is('idle');
    await pause(400);
    check('⌘⇧M starts it; Esc throws the recording away', recordings().length === 1 && (await value()) === '' && !(await shown('#voice-live')));
    state.said.push('Run the tests.');
    await app.key('m', { meta: true, shift: true });
    await is('recording');
    await app.evaluate(`document.querySelector('#input').focus()`);
    await pause(900);
    await app.key('Enter');
    await until(async () => (await value()) === 'Run the tests.');
    check('↵ ends the recording and sends nothing yet', (await app.count('.msg.user')) === 0);
    state.replies.push({ content: 'They pass.' });
    await app.key('Enter');
    await until(() => app.count('.msg.assistant'), 8000);
    check('… the next ↵ sends it as typed text', /Run the tests\./.test(await app.text('.msg.user')));
    await app.waitIdle();

    // ---------- What goes wrong ----------
    state.said.push({ status: 401, error: 'Incorrect API key' });
    await app.key('m', { meta: true, shift: true });
    await is('recording');
    await pause(700);
    await app.key('m', { meta: true, shift: true });
    await is('idle');
    await until(error);
    check('a refusal is said at the button', /refused the key \(HTTP 401\)/.test(await error()), await error());
    check('the microphone is let go after each', (await app.evaluate(`navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', (e) => e.name)`)) === 'NotAllowedError');
    await app.evaluate(`window.oc.rpc('voice.start')`);
    const video = await app.evaluate(`navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => 'given', (e) => e.name)`);
    await app.evaluate(`window.oc.rpc('voice.stop')`);
    check('the camera is never given, also while it records', video === 'NotAllowedError', video);
    await app.close();

    // ---------- Nothing said ----------
    app = await launch({ mock: true, size: { width: 1100, height: 760 }, config: { voice: { provider: 'portkey' } }, args: mics(sound(path.join(tmp, 'silence.wav'), false)) });
    await allowed();
    await until(() => app.evaluate(`Boolean(document.querySelector('#voice-btn')?.offsetParent)`));
    await app.realClick(`document.querySelector('#voice-btn')`);
    await until(() => app.evaluate(`document.querySelector('#voice-btn').dataset.state === 'recording'`));
    await pause(900);
    await app.realClick(`document.querySelector('#voice-btn')`);
    await until(() => app.evaluate(`document.querySelector('.inline-error')?.textContent`));
    check('silence is not sent anywhere', /Nothing was heard/.test(await app.evaluate(`document.querySelector('.inline-error').textContent`)) && !app.mock.state.requests.some((r) => r.url === '/v1/audio/transcriptions'));
  } catch (err) {
    check(`no crash: ${err.message}`, false);
  } finally {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`screenshots: ${shots}`);
  process.exit(done() ? 1 : 0);
})();
