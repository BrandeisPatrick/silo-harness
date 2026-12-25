// Remote control: a small web page, served by the app, for following and steering sessions from another device.
// Off until the user turns it on. Types only.

export interface RemoteStatus {
  /** The setting */
  enabled: boolean;
  /** The server is listening */
  running: boolean;
  /** localhost: this Mac only. lan: other devices on the same network. */
  bind: 'localhost' | 'lan';
  port: number | null;
  /** Links that open the remote page, access token included; one per address the server answers on */
  urls: string[];
  /** Devices connected right now */
  clients: number;
  /** The setting: other devices connect over HTTPS */
  https: boolean;
  /** What a phone installs once for that, when there is one */
  certificate?: { until: number; /** It is not for this Mac's present name or address */ stale: boolean };
  startedAt?: number;
  /** Why it could not start */
  error?: string;
  /** The organisation that manages this copy turned it off: why, to show beside a switch that does nothing */
  refused?: string;
}

export interface RemoteRpc {
  'remote.status': () => RemoteStatus;
  /** Turns it on (and saves the setting) */
  'remote.start': () => RemoteStatus;
  'remote.stop': () => RemoteStatus;
  /** Changes where it listens; restarts the server when it is running */
  'remote.configure': (patch: { bind?: 'localhost' | 'lan'; port?: number; https?: boolean }) => RemoteStatus;
  /** Replaces the access token: every link handed out so far stops working */
  'remote.newLink': () => RemoteStatus;
  /** Shows the certificate's file in Finder, to send to a phone; 'new' makes another first (phones install it again) */
  'remote.certificate': (which?: 'new') => RemoteStatus;
}

export interface RemoteEvents {
  'remote:changed': RemoteStatus;
}
