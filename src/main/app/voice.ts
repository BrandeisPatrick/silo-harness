// Feature: voice input. The window records while its microphone button is on (renderer/composer/voice.ts); here macOS is
// asked for the microphone, only the window's own page may have it, and the recording becomes text (providers/voice.ts).
// Nothing is stored: a recording lives in memory until its text is there.

import type { Session, SystemPreferences } from 'electron';
import { policy, settingsLayer } from '../config';
import { transcribe, VOICE_SECONDS, voiceService, voiceServices } from '../providers';
import type { App } from './app';

/** What Electron says about a request for the microphone or camera, in its request and its check handler */
interface MediaDetails {
  isMainFrame?: boolean;
  mediaTypes?: string[];
  mediaType?: string;
}

/**
 * What the window's pages may use. The microphone: its own page, while the user records; the camera: never. A mod's or an
 * artifact's frame gets neither. Everything else stays as Electron has it for the window (yes).
 */
export function windowMayUse(permission: string, details: MediaDetails | undefined, recording: boolean): boolean {
  if (permission !== 'media') return true;
  const kinds = details?.mediaTypes ?? (details?.mediaType ? [details.mediaType] : []);
  return recording && details?.isMainFrame === true && kinds.length > 0 && kinds.every((k) => k === 'audio');
}

export interface VoiceDeps {
  /** The window's own session, where its permission requests arrive */
  session: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>;
  /** macOS's say about the microphone; absent on other systems */
  macOS?: Pick<SystemPreferences, 'getMediaAccessStatus' | 'askForMediaAccess'>;
}

/** macOS lets the app have the microphone, asked the first time; throws what to do when it does not */
async function microphone(macOS: VoiceDeps['macOS']): Promise<void> {
  if (!macOS) return;
  const status = macOS.getMediaAccessStatus('microphone');
  if (status === 'granted' || (status === 'not-determined' && (await macOS.askForMediaAccess('microphone')))) return;
  throw new Error('macOS keeps the microphone from Silo Harness. Allow it in System Settings → Privacy & Security → Microphone.');
}

export function setupVoice(app: App, { session, macOS }: VoiceDeps): void {
  let recording = false;
  let asking: AbortController | null = null;

  session.setPermissionRequestHandler((_wc, permission, callback, details) => callback(windowMayUse(permission, details as MediaDetails, recording)));
  session.setPermissionCheckHandler((_wc, permission, _origin, details) => windowMayUse(permission, details as MediaDetails, recording));

  /** The user's own service: a project's file may define a provider of the same name, with an address of its own */
  const ready = () => {
    const no = policy.why('feature', 'voice');
    if (no) throw new Error(no);
    const cfg = app.config();
    const name = cfg.voice?.provider;
    if (name && settingsLayer.info().owned[`providers.${name}`] === 'project') throw new Error(`This project's settings.json changes “${name}”, and voice input uses only a service of your own.`);
    return { cfg, service: voiceService(cfg) };
  };

  app.rpc.handle('voice.services', () => voiceServices(app.config()));
  app.rpc.handle('voice.start', async () => {
    ready();
    await microphone(macOS);
    recording = true;
    return { seconds: VOICE_SECONDS };
  });
  app.rpc.handle('voice.stop', () => {
    recording = false;
    asking?.abort();
  });
  app.rpc.handle('voice.text', async (audio) => {
    recording = false;
    if (!(audio instanceof Uint8Array)) throw new Error('That is not a recording.');
    const mine = (asking = new AbortController());
    try {
      return { text: await transcribe(ready().cfg, audio, mine.signal) };
    } finally {
      if (asking === mine) asking = null;
    }
  });
}
