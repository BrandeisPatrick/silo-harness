# Telemetry

Silo can send numbers about its work to a server of yours, in the format of [OpenTelemetry](https://opentelemetry.io) (OTLP over HTTP, as JSON), which its Collector and many monitoring services read. It is off until you name an address, and nothing goes to us.

```json
{
  "telemetry": {
    "endpoint": "https://otel.example.com",
    "headers": { "authorization": "Bearer ${OTEL_TOKEN}" }
  }
}
```

In your own `~/.silo-harness/settings.json`, or in the file of [your organisation](enterprise.md). A project's file and a plugin cannot set it.

| Setting | What it is |
| --- | --- |
| `endpoint` | The address of an OTLP server over HTTP. Silo adds `/v1/traces` and `/v1/metrics`. Empty: off |
| `headers` | Sent with each request, for a token. `${VAR}` is taken from the environment or from `env` in the same settings.json, which [keeps it in the Keychain](configure.md#keys-in-the-keychain) |

`silo doctor --reach` and Settings → Developer → Network → Check connections try the address.

## What is sent

Each run, model call and tool call is a span, in the app, in `silo run` and in an editor's panel. The calls stand under their run, and a sub-session's run under the one that started it.

| Span | What it says |
| --- | --- |
| `invoke_agent`: a run | When and how long, how it ended (`done`, `aborted`, `error`, `max_turns`, `max_spend` …), the permission mode, how many calls, dollars where every price is known |
| `chat <model>`: a model call | When and how long, the model and the host it is at, what it was for (`turn`, `check`, `title`, `compaction` …), tokens read, written and from the cache, dollars where the price is known |
| `execute_tool <tool>`: a tool call | When and how long, the tool's name, `ok`, `failed`, `refused` or `not run`, and what decided it (`mode`, `rule`, `hook`, `person` …) |

And counters, which go up from the start of each process:

| Counter | By |
| --- | --- |
| `silo.runs` | `outcome` |
| `silo.model.calls` | model, `purpose` |
| `silo.tokens` | model, `type`: `input`, `cache_read`, `cache_write`, `output` |
| `silo.cost`, in dollars | model |
| `silo.tool.calls` | tool, `outcome` |

With each request go Silo's version, the system (`darwin`, `linux`), whether it was the app, `silo run` or `silo acp`, and a random number for the process. The session's id is on each span, to find it again in the [audit log](records.md#the-audit-log).

**What is never sent:** prompts, answers, commands, what a tool was given or gave back, paths, project and session names, error messages, your name or this computer's. Names you or your organisation chose are sent as they are: a model's, the host's, and an MCP server's in the names of its tools. The server sees the address you connect from, as every server does. To tell teams apart, give each a header or an endpoint of its own.

A model call that failed is not a span of its own; its run says `error`. Tokens and dollars are the ones Silo counts for [usage](records.md#usage), an estimate.

## When

Every five seconds while there is something to say, and once more when Silo ends. A server that does not answer is asked again after a minute; up to 2,000 spans wait for it, then the oldest go. The work never waits, but for a second and a half at the end. If Silo quits while the server is away, what waited is lost, and a line says so (of `silo run`, on its error output): it is a measure, not a record. The [audit log](records.md) is the record.

Requests go [the way your network needs](configure.md#the-network), proxy and certificates included. With `network.offline` nothing goes to a public address, and a server on your own network still gets it. A redirect is not followed, so the headers reach no other server.

## For an organisation

In the [managed file](enterprise.md) the address and headers hold for everybody, and a person's own headers are not sent there. `"telemetry": { "endpoint": "" }` keeps it off. The file can be read by everyone who uses the Mac: use a token that can write and nothing else, and tell people what you collect. Settings → Developer lists what the file sets.
