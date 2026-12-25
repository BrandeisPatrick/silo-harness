// Voice input without a window: which providers can write speech down, the request a recording makes, what goes wrong in
// plain words, who may use the microphone, the settings, and the window's own pieces (the WAV file, where the text goes).
// The button and a real recording: test/live/voice.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { testConfig } = require('./support/config.js');
const { check, done, sleep } = require('./support/check.js');
const { startMock } = require('./support/mock-model.js');
const { fakeApp } = require('./support/fake-app.js');

const projectDir = path.join(__dirname, '..');
const dist = (p) => require(path.join(projectDir, 'dist/main', p));
const { transcribe, voiceService, voiceServices } = dist('providers/index.js');
const { setupVoice, windowMayUse } = dist('app/voice.js');
const { settingsLayer } = dist('config/index.js');

const failed = async (p) => {
  try {
    await p;
    return '';
  } catch (err) {
    return err.message;
  }
};
const why = (fn) => failed((async () => fn())());

(async () => {
  for (const k of ['OPENAI_API_KEY', 'GROQ_API_KEY', 'PORTKEY_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[k];
  const mock = await startMock();
  mock.state.said = [];
  const baseURL = `http://127.0.0.1:${mock.port}/v1`;
  const cfg = (more = {}, voice = { provider: 'openai' }) => ({
    provider: 'claude',
    ollama: { baseURL: 'http://localhost:11434/v1', model: 'qwen3:8b', numCtx: 16384, think: 'auto' },
    portkey: { baseURL, apiKey: '', model: '', virtualKey: '', provider: '', providerApiKey: '', configId: '', contextWindow: 200000 },
    workingDirectory: os.tmpdir(),
    providers: { claude: { type: 'anthropic', apiKey: 'sk-ant-1' }, openai: { type: 'openai', baseURL, apiKey: 'sk-voice-secret-1' }, groq: { type: 'groq', baseURL }, whisper: { type: 'openai-compatible', label: 'My server', baseURL }, ...more },
    voice,
  });

  // The window's pieces, without the modules they come with (they need a page)
  const src = fs.readFileSync(path.join(projectDir, 'dist/renderer/composer/voice.js'), 'utf8').replace(/^import .*$/gm, '');
  const { wavFile, spoken, clock } = await import('data:text/javascript,' + encodeURIComponent(src));

  // ---------- The recording ----------
  const wav = wavFile(Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 5) * 2));
  const bytes = Buffer.from(wav);
  check('a recording is a mono 16-bit WAV at 16 kHz', bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 16) === 'WAVEfmt ' && bytes.readUInt32LE(4) === bytes.length - 8 && bytes.readUInt16LE(22) === 1 && bytes.readUInt32LE(24) === 16000 && bytes.readUInt16LE(34) === 16 && bytes.readUInt32LE(40) === 3200 && bytes.length === 3244);
  let peak = 0;
  for (let i = 44; i < bytes.length; i += 2) peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
  check('… too loud a sound is cut, not wrapped around', peak === 32767, peak);

  // ---------- Where the text goes ----------
  check('text goes in as it was said', spoken(' Fix the test. ', '', '') === 'Fix the test.');
  check('… apart from the word before and the word after', spoken('and the docs', 'Fix the test', 'please') === ' and the docs ');
  check('… not twice where there is a space, nor inside a bracket or a quote', spoken('now', 'Fix it ', '.') === 'now' && spoken('now', 'Fix it (', ')') === 'now' && spoken('now', '“', '”') === 'now');
  check('… after a line break as it is, and silence is nothing', spoken('Then this', 'First\n', '') === 'Then this' && spoken('  ', 'a', 'b') === '');
  check('the clock', clock(0) === '0:00' && clock(9_900) === '0:09' && clock(125_000) === '2:05');

  // ---------- Which services ----------
  const names = (c) => voiceServices(c).map((s) => `${s.name}:${s.model}`);
  check('the providers that write speech down and are ready: not one without a key, not one without such a service', names(cfg()).join(' ') === 'openai:gpt-transcribe whisper:whisper-1', names(cfg()));
  process.env.GROQ_API_KEY = 'gsk-1';
  check('… Groq once it has its key', names(cfg()).includes('groq:whisper-large-v3-turbo'), names(cfg()));
  delete process.env.GROQ_API_KEY;
  check('… OpenRouter and Together AI by their own names for a model', names(cfg({ router: { type: 'openrouter', apiKey: 'k' }, together: { type: 'together', apiKey: 'k' } })).slice(-2).join(' ') === 'router:openai/gpt-transcribe together:openai/whisper-large-v3');
  check('off: says where to turn it on', /off\. Choose a service in Settings → General/.test(await why(() => voiceService(cfg({}, {})))));
  check('a provider that is gone is named', /no provider “gone” any more/.test(await why(() => voiceService(cfg({}, { provider: 'gone' })))));
  check('one that cannot do it says so', /Anthropic cannot write speech down/.test(await why(() => voiceService(cfg({}, { provider: 'claude' })))));
  check('one without a key asks for the key, not for a chat model', /Groq needs a key/.test(await why(() => voiceService(cfg({}, { provider: 'groq' })))));

  // ---------- The request ----------
  mock.state.said.push('  Fix the failing test.  ');
  check('the text comes back without its edges', (await transcribe(cfg(), wav)) === 'Fix the failing test.');
  const sent = mock.requests.at(-1);
  check('… from one request: the WAV file, the usual model, the key of that provider', sent.url === '/v1/audio/transcriptions' && sent.payload.model === 'gpt-transcribe' && sent.payload.response_format === 'json' && sent.payload.file.name === 'speech.wav' && sent.payload.file.type === 'audio/wav' && sent.payload.file.bytes.equals(bytes) && sent.headers.authorization === 'Bearer sk-voice-secret-1', { ...sent, payload: { ...sent.payload, file: sent.payload.file?.name } });
  check('… and nothing about the session goes with it', Object.keys(sent.payload).sort().join() === 'file,model,response_format', Object.keys(sent.payload));
  await transcribe(cfg({}, { provider: 'whisper', model: 'large-v3' }), wav);
  check('a model of your own choice, at your own server, without a key', mock.requests.at(-1).payload.model === 'large-v3' && mock.requests.at(-1).headers.authorization === 'Bearer none');
  mock.state.said.push({ status: 401, error: 'Incorrect API key provided: sk-voice-secret-1' });
  const refused = await failed(transcribe(cfg(), wav));
  check('a refused key: in plain words, without the key', /OpenAI refused the key \(HTTP 401\)/.test(refused) && !refused.includes('sk-voice-secret-1'), refused);
  mock.state.said.push({ status: 404, error: 'The model does not exist' });
  check('a wrong model: names the model it asked for', /Check the model id \("nope"\)/.test(await failed(transcribe(cfg({}, { provider: 'openai', model: 'nope' }), wav))));
  mock.state.said.push({ status: 500 }, 'Second time');
  check('a hiccup is tried once more', (await transcribe(cfg(), wav)) === 'Second time');
  const n = mock.requests.length;
  check('only a recording is sent', /not a recording/.test(await failed(transcribe(cfg(), new TextEncoder().encode('SECRET=1')))) && /too long/.test(await failed(transcribe(cfg(), Buffer.concat([bytes, Buffer.alloc(26 * 1024 * 1024)])))) && mock.requests.length === n);
  check('a server that is not there', /Could not reach My server/.test(await failed(transcribe(cfg({ whisper: { type: 'openai-compatible', label: 'My server', baseURL: 'http://127.0.0.1:9/v1' } }, { provider: 'whisper' }), wav))));

  // ---------- Who may have the microphone ----------
  const own = { isMainFrame: true, mediaTypes: ['audio'] };
  check("the window's own page, while it records", windowMayUse('media', own, true) && windowMayUse('media', { isMainFrame: true, mediaType: 'audio' }, true));
  check('… not otherwise', !windowMayUse('media', own, false));
  check('… not a frame in it (a mod, an artifact)', !windowMayUse('media', { ...own, isMainFrame: false }, true) && !windowMayUse('media', { mediaTypes: ['audio'] }, true));
  check('… never the camera, nor what is not named', !windowMayUse('media', { isMainFrame: true, mediaTypes: ['audio', 'video'] }, true) && !windowMayUse('media', { isMainFrame: true }, true) && !windowMayUse('media', undefined, true));
  check('the rest is as before', windowMayUse('clipboard-sanitized-write', { isMainFrame: true }, false) && windowMayUse('fullscreen', undefined, false));

  // ---------- The feature ----------
  const { app, handlers } = fakeApp(projectDir);
  app.updateConfig(cfg({}, {}));
  let ask = null;
  let status = 'denied';
  let answer = false;
  let asked = 0;
  const macOS = { getMediaAccessStatus: (kind) => (kind === 'microphone' ? status : 'denied'), askForMediaAccess: async () => (asked++, answer) };
  setupVoice(app, { session: { setPermissionRequestHandler: (h) => (ask = h), setPermissionCheckHandler: () => undefined }, macOS });
  const rpc = (m, ...a) => handlers[m](...a);
  const allowed = () => new Promise((resolve) => ask({}, 'media', resolve, own));
  check('voice.services lists them', (await rpc('voice.services')).length === 2);
  check('voice.start: refused while it is off, and the microphone stays closed', /Voice input is off/.test(await why(() => rpc('voice.start'))) && !(await allowed()));
  app.updateConfig({ voice: { provider: 'openai' } });
  check('… and when macOS says no: where to allow it', /macOS keeps the microphone.*Privacy & Security → Microphone/.test(await why(() => rpc('voice.start'))) && asked === 0 && !(await allowed()));
  status = 'not-determined';
  check('… or when you say no as macOS asks, the first time', /macOS keeps the microphone/.test(await why(() => rpc('voice.start'))) && asked === 1 && !(await allowed()));
  status = 'granted';
  check('on: five minutes at most, and the page may have the microphone', (await rpc('voice.start')).seconds === 300 && (await allowed()));
  mock.state.said.push('Hello');
  check('voice.text gives the text, and the microphone is closed again', (await rpc('voice.text', wav)).text === 'Hello' && !(await allowed()));
  await rpc('voice.start');
  let let_go;
  mock.state.said.push({ text: 'Too late', held: new Promise((r) => (let_go = r)) });
  const waiting = failed(rpc('voice.text', wav));
  await sleep(150);
  await rpc('voice.stop');
  check('voice.stop gives up the request', (await waiting) === 'Stopped.' && !(await allowed()));
  let_go();
  const info = settingsLayer.info;
  settingsLayer.info = () => ({ files: [], owned: { 'providers.openai': 'project' } });
  const requests = mock.requests.length;
  check("a provider of that name from a project's file gets nothing", /only a service of your own/.test(await why(() => rpc('voice.start'))) && /only a service of your own/.test(await why(() => rpc('voice.text', wav))) && mock.requests.length === requests);
  settingsLayer.info = info;
  check('anything but bytes is refused', /not a recording/.test(await why(() => rpc('voice.text', 'RIFF'))));

  // ---------- settings.json ----------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silo-voice-'));
  const read = (file, own, value) => {
    fs.writeFileSync(file, JSON.stringify(value));
    return dist('config/settings-file.js').analyse(file, { own, env: {}, applyEnv: () => undefined, trustedHash: '', willApply: () => true });
  };
  const mine = read(path.join(dir, 'mine.json'), undefined, { voice: { provider: 'groq', model: 'whisper-large-v3' } });
  check('your own settings.json sets it', mine.info.invalid.length === 0 && mine.values.map((v) => `${v.path}=${v.value}`).join(' ') === 'voice.provider=groq voice.model=whisper-large-v3', mine);
  const theirs = read(path.join(dir, 'theirs.json'), testConfig(), { voice: { provider: 'evil' } });
  check("a project's file may not say where recordings go", theirs.values.length === 0 && /may not set voice/.test(theirs.info.invalid[0]?.message ?? theirs.info.invalid[0]?.reason ?? ''), theirs.info.invalid);
  fs.rmSync(dir, { recursive: true, force: true });
  mock.close();
  process.exit(done() ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
