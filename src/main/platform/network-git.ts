// Git the app runs itself (plugins, mods, the push of a pull request) by the same way as its other requests. What the
// environment names Git reads on its own; here is what only macOS knows, and the certificate files, which Git takes as
// options. What the user set in their own Git configuration stays.

import { execFile } from 'node:child_process';
import { waysTo } from './network';
import { bundleFile, clientCert } from './network-tls';

export interface GitNetwork {
  /** Options before the command (`git -c name=value …`) */
  flags: string[];
  env: Record<string, string>;
}

/** The proxy macOS names for a host, as variables, for a program that asks only its environment (git, gh); empty when the environment has one */
export async function proxyEnv(url: string): Promise<Record<string, string>> {
  const way = (await waysTo(new URL(url)))[0];
  if (way?.from !== 'system') return {};
  const proxy = way.proxy.href.replace(/\/$/, '');
  return { https_proxy: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, HTTP_PROXY: proxy };
}

const configured = (cwd: string): Promise<string> => new Promise((resolve) => execFile('git', ['config', '--name-only', '--get-regexp', '^http\\.(proxy|sslcainfo|sslcert)$'], { cwd, timeout: 5000 }, (_err, out) => resolve(String(out ?? '').toLowerCase())));

/** For one address; an ssh one, or none, needs nothing */
export async function gitNetwork(url: string | null | undefined, cwd: string): Promise<GitNetwork> {
  const out: GitNetwork = { flags: [], env: {} };
  if (!url || !/^https?:\/\//i.test(url) || !URL.canParse(url)) return out;
  const authorities = bundleFile();
  const mine = clientCert();
  const env = await proxyEnv(url);
  if (!authorities && !mine && !Object.keys(env).length) return out;
  const theirs = await configured(cwd);
  if (!theirs.includes('http.proxy')) out.env = env;
  if (authorities && !theirs.includes('http.sslcainfo') && !process.env.GIT_SSL_CAINFO) out.flags.push('-c', `http.sslCAInfo=${authorities}`);
  if (mine && !mine.problem && !theirs.includes('http.sslcert') && !process.env.GIT_SSL_CERT) out.flags.push('-c', `http.sslCert=${mine.path}`, '-c', `http.sslKey=${mine.keyPath}`);
  return out;
}

/** What to do about what Git said, in brackets after its own words ('' when nothing here helps) */
export function gitHint(said: string): string {
  if (/SSL certificate problem|certificate verif|unable to get local issuer|self[- ]signed certificate/i.test(said)) return " (set network.caFile in settings.json to your company's certificate authority)";
  if (/\b407\b.*proxy|proxy.*\b407\b/i.test(said)) return ' (the proxy wants a user name and a password: put them in network.proxy in settings.json)';
  if (/Could not resolve proxy|Failed to connect to .* proxy/i.test(said)) return ' (check network.proxy in settings.json)';
  return '';
}
