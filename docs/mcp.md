# MCP servers

1. Settings → MCP servers → **New** → **New server…**. **Import…** takes the servers from another app's file (`.mcp.json`, `claude_desktop_config.json`, VS Code's `mcp.json`) into the same form.
2. Paste the server's command line, its URL, or the JSON from its README; the line under it says what was understood.
3. Check the suggested name and the scope (this Mac, or this project's `.mcp.json`); add environment variables for a command or headers for a URL.
4. **Add**. A remote server that wants a sign-in shows **Sign in**; `/mcp` in a conversation lists every server and what it needs.

Servers come from Settings → MCP servers (stored in the app's `config.json` under `mcpServers`) and from a project's `.mcp.json` (Claude Code's format; off until you turn each one on), and from installed [plugins](plugins.md). The model calls their tools as `mcp__<server>__<tool>`.

A session starts without a server's tools: the system prompt names each connected server (`mcp:<server>`) with its tools' names, and the model loads a server with `load_tools`, by calling one of its tools, or because your message names the server. It stays loaded for the session. Loading changes nothing about approvals: each call asks as before. With Tools offered set to all, every server's tools are sent from the start.

## Config keys

```json
{
  "mcpServers": {
    "files": { "command": "npx", "args": ["-y", "@scope/server"], "env": { "KEY": "${KEY}" }, "timeout": 300000 },
    "linear": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "disabledTools": ["delete_issue"],
      "oauth": { "clientId": "abc123", "callbackPort": 8765, "scopes": ["read", "write"] }
    }
  }
}
```

| Key | Transport | Meaning |
| --- | --- | --- |
| `command`, `args`, `env`, `cwd` | stdio | The process to start. `${VAR}` and `${VAR:-default}` expand. |
| `url`, `type` (`http` or `sse`), `headers` | remote | `http` falls back to SSE when the server answers 400, 404 or 405 (an older server); never on 401 or 403. |
| `disabled` | any | Off. |
| `timeout` | any | Milliseconds a tool call may take (1000–86400000; default 120000). Each progress notification from the server starts it again, up to 10 minutes in all (or `timeout`, if longer). Stop cancels a call at once. |
| `enabledTools` | any | Only these tools (exact names) are offered to the model. An empty list offers none. |
| `disabledTools` | any | These tools are never offered. Wins over `enabledTools`. Settings → MCP servers lists them as off; for a user server each tool's switch writes this list. |
| `oauth.clientId` | remote | A client registered with the authorization server beforehand. Without it the app registers itself (dynamic client registration). |
| `oauth.callbackPort` | remote | A fixed port for the sign-in callback on 127.0.0.1 (some pre-registered clients need one). Default: a free port. |
| `oauth.scopes` | remote | Scopes to ask for (a list, or one space-separated string). Default: what the server advertises. |

Changing a server's keys reconnects it.

## Values for a project's servers

Adding a server with scope "This project" writes `${KEY}` references into `.mcp.json`, never the values you type under Environment (a command) or Headers (a URL; the reference is named for the server and the header, `TRACKER_AUTHORIZATION`). The values stay in the app's settings on this Mac (`mcpProjectValues`, by folder and server), expand only that server's own references, ahead of the app's environment, and go when the server is removed. Pasted JSON for the project is written as pasted, but refused when a value in it looks like a token.

## Project servers and trust

A project's `.mcp.json` servers stay off until you trust each one (**Trust** on its row, then confirm). A trusted server's tools that say they are read-only (`readOnlyHint`) run without asking; the rest ask as any server's do. Trust covers the entry as written: when its command, arguments, URL, headers or environment change (after a pull, say), the server stops with "Changed since you trusted it." until you trust it again. A `${VAR}` value changing does not count. The app keeps the names in `mcpTrusted` and a SHA-256 of each entry in `mcpTrustedEntries`, both by folder.

## Statuses

Each row has at most one action before its switch. A click on its name opens the rest: its command or address, Reconnect, Sign out, Show log, Copy config and Remove, and its tools.

| Status | Shown as | Action | What happens |
| --- | --- | --- | --- |
| `connecting` | Connecting… | | |
| `connected` | Connected · *n* tools | | |
| `reconnecting` | Reconnecting… | | A remote server's connection dropped. The app tries 5 times, waiting 1 s, 2 s, 4 s, 8 s, 16 s (doubling, at most 30 s). A tool call made meanwhile waits up to 60 s, then fails with one line. Then `error`, where it goes on trying while the server cannot be reached. |
| `needs-auth` | Needs sign-in | Sign in | The server answered 401. Nothing more happens until you click Sign in. |
| `authorizing` | Signing in… | Cancel | Sign-in is open in your browser. |
| `error` | Failed | Retry | One line says why: for a local server, the last line it printed (Show log has the rest). A stdio server that exited after it was connected starts again on its next tool call, once; if that fails it stays here. A remote server that cannot be reached (no network, a VPN that is off, HTTP 502 to 504, or the same with the sign-in server that renews its token), "Not reachable: … Silo keeps trying.", is tried every minute, and at once by Retry, a tool call, a run that starts, or your Mac waking up. The model keeps its tools meanwhile, and a call says that it is not connected. Any other answer, such as 403 or 404, ends the tries. |
| `disabled` | Off | | |
| `blocked` | Not trusted | Trust | A project server nobody trusted yet, or one whose entry changed since. Trust first shows what will run, that its read-only tools run without asking, and which `${VAR}`s it reads and where it sends them. |

A `${VAR}` the config uses that is not set shows on the row as "Not set: $VAR". Copy config writes every env and header value as a `${VAR}` reference, never the value; Show log cuts tokens from what it shows and is never sent to the model.

No reconnection runs for a server you turned off or removed, or after a sign-in failure.

## Sign-in (OAuth)

For remote servers without their own `Authorization` header. It uses the MCP SDK's client auth:

![Settings → MCP servers: one remote server connected with 7 tools, one waiting for you to sign in](releases/0.13.0/mcp-sign-in.png)

1. You click **Sign in**. The app listens on `127.0.0.1` (a free port, or `oauth.callbackPort`) at `/callback`.
2. It reads the server's protected-resource and authorization-server metadata, registers a client unless `oauth.clientId` is set, and opens the authorization page in your default browser. The request carries a random `state` and a PKCE S256 challenge.
3. The browser comes back to the callback. One request with the right path and `state` is accepted; the page says "Signed in. You can close this tab." and the listener closes. A wrong `state` or an error ends the sign-in. The listener also closes after 5 minutes or on Cancel.
4. The code is exchanged for tokens, the tokens are stored and the server connects.

When the access token expires the SDK uses the refresh token. If the sign-in server refuses it, the server goes back to `needs-auth`: the app never opens a browser by itself. **Sign out** deletes the server's tokens and client registration; removing the server does too.

Safety: authorization, token and registration endpoints must be `https:` (or `http:` to `localhost`, `127.0.0.1`, `[::1]`); others are refused before any request. Only such URLs are opened in the browser. Tokens, codes and verifiers are never logged, are cut from error text, and never reach the model. The PKCE verifier stays in memory.

## Where tokens are kept

`mcp-auth.json` in the app's data folder (`~/Library/Application Support/Silo Harness/`), mode 0600, written atomically. One entry per server (its scope and name, and for a project's server the project's folder, so two projects may each have a `jira` with an account of its own) with the server URL, tokens, client registration and discovery result; an entry whose URL no longer matches the server is ignored. Nothing is written until you sign in.

Not the macOS Keychain, where [API keys](configure.md#keys-in-the-keychain) are: tokens are renewed often and hold more than one line. The store is an interface (`TokenStore` in `src/main/mcp/mcp-auth.ts`), so a keychain store can be added once the build is Developer ID signed.

## Calls at the same time

Calls of tools a server marks as read-only (`readOnlyHint`, and not `destructiveHint`) run at the same time as each other and as the app's own reads, up to `toolConcurrency` of them ([latency.md](latency.md#calls-that-run-together)). A call of any other tool runs alone. For a server that answers wrongly when it gets two calls at once, leave the mark off its tools or set `toolConcurrency` to 1.

## Large results

A text result over 100,000 characters is written in full to `<os tmp>/silo-harness/mcp-results/<session id>/` (folders 0700, files 0600; files older than a day are removed when the app starts), once your [hooks](hooks.md#changing-what-a-tool-returned) have seen it and changed nothing. The model gets the path, the first 60,000 and last 10,000 characters and how many were left out, and can read the file in parts. The path comes first, so it survives the 30,000-character cut the conversation view applies to every tool result. Images and other parts are unchanged.

## Server instructions

A server's `instructions` (from the handshake) are kept, at most 2,000 characters: `McpManager.serverInstructions()`. They go in the prompt as quoted notes, 8,000 characters at most for all servers (`serverNotes` in `agent/prompt.ts`). They are untrusted text from the server.
