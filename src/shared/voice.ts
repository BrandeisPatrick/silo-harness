// Voice input: what the window asks (app/voice.ts). Types only.

/** AppConfig.voice: which provider writes down what is said in the chat bar; no provider: voice input is off */
export interface VoiceConfig {
  /** A provider's name (`openai`, `groq`, …) */
  provider?: string;
  /** Its speech-to-text model; empty: the usual one of that service */
  model?: string;
}

export interface VoiceService {
  /** The provider's name */
  name: string;
  label: string;
  /** The model it uses when none is set */
  model: string;
}

export interface VoiceRpc {
  /** The providers that can write speech down and are ready to use */
  'voice.services': () => VoiceService[];
  /** Before each recording: the service can be used and macOS lets Silo have the microphone. Fails in plain words */
  'voice.start': () => { seconds: number };
  /** The recording is over and was thrown away, or its text is not wanted any more */
  'voice.stop': () => void;
  /** The text of a recording (a WAV file) */
  'voice.text': (audio: Uint8Array) => { text: string };
}
