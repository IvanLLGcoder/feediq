# Providers

FeedIQ does not ship a model. Grading, profile refinement and fact-checking all
go through one interface — `runLLM(prompt, {effort, schema, task})` — and you
pick what sits behind it on the options page, section **Intelligence provider**.

| Provider | Billing | Default model | Fact-check | Key needed |
|---|---|---|---|---|
| `codex` | your Codex subscription | `gpt-5.6-luna` | yes | no (CLI login) |
| `claude` | your Claude subscription | `haiku` | yes | no (CLI login) |
| `anthropic` | per token | `claude-opus-5` | no | yes |
| `fireworks` | per token | `accounts/fireworks/models/deepseek-v4-flash-0731` | no | yes |
| `openai-compat` | depends on the endpoint | you choose | no | yes |

A grade is one call over a full transcript, so the practical difference between
providers is cost and latency, not much else. If you already pay for a Codex or
Claude subscription, the CLI providers are the cheapest way to run FeedIQ and
the only ones that can fact-check.

## Codex CLI

Install and sign in with the vendor's own instructions, then confirm the binary
answers:

```sh
codex --version
```

Select **Codex CLI** in the options page. No key is stored; calls are billed to
your existing subscription.

How FeedIQ drives it:

- The fast path is a persistent `codex mcp-server` child spoken to over stdio
  JSON-RPC (`tools/call codex`), auto-respawned on death. `codex exec` has a
  floor of roughly 12 seconds per call regardless of configuration; a warm
  MCP child is much faster and can run several calls in parallel.
- After a failure the MCP path enters a 5-minute cooldown and calls fall back to
  `codex exec --output-schema`. MCP timeouts specifically do **not** fall back —
  a timeout means the model is slow, not that the transport is broken, and
  retrying would double the spend.
- `FEEDIQ_CODEX_MCP=0` disables the MCP path entirely and forces `exec`.
- Every `exec` call passes `-s read-only`, `--skip-git-repo-check`,
  `-c approval_policy="never"` and `-c mcp_servers={}`, with the prompt on an
  explicitly ended stdin pipe (argv fails on long transcripts, and an open pipe
  hangs codex).
- `web_search=live` is enabled for fact-check calls only. Grading never
  searches.

## Claude Code CLI

Install and sign in with the vendor's own instructions, then confirm:

```sh
claude --version
```

Select **Claude Code CLI**. No key is stored; calls are billed to your existing
subscription.

How FeedIQ drives it:

- `claude -p --output-format json --model <model>`, prompt on an ended stdin
  pipe. FeedIQ parses the `result` field of the JSON envelope and checks
  `is_error`.
- Tools are restricted per task: `--allowedTools ""` (no tools at all) for
  grading and profile refinement, `--allowedTools WebSearch` for fact-check
  only.
- Default model `haiku`. Any model id your CLI accepts works; enter it in the
  model field.

## Anthropic API

Create a key in the Anthropic console, then paste it into the API-key field in
the options page. It is a password input, submitted write-only to the bridge and
stored in `llm-keys.json` (0600) — the extension never keeps it.

- Base URL: `https://api.anthropic.com`.
- Default model: `claude-opus-5`. Any Messages API model id matching
  `/^[A-Za-z0-9._:\/-]{1,120}$/` is accepted.
- Structured output uses the Messages API `output_config.format`.
- Environment fallback: `ANTHROPIC_API_KEY`, used only when no key is stored in
  the file. Its status shows as `source: env`.

## Fireworks

Fireworks is an `openai-compat` preset with its base URL and default model
filled in.

- Base URL: `https://api.fireworks.ai/inference/v1`.
- Default model: `accounts/fireworks/models/deepseek-v4-flash-0731`. The bare id
  `deepseek-v4-flash` returns 404 — the fully-qualified account path is
  required.
- Environment fallback: `FIREWORKS_API_KEY`.

## OpenAI-compatible endpoints

Anything that speaks the OpenAI chat-completions shape, including routers and
self-hosted gateways. Enter a base URL and a model id.

- The base URL must parse as `https:` with a non-loopback host and match
  `/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i`. Trailing slashes are
  trimmed. `FEEDIQ_ALLOW_INSECURE_BASE_URL=1` relaxes this and exists for tests
  pointing at a fake server on 127.0.0.1 — do not set it in normal use.
- Structured output uses `response_format` with `json_object`.
- Environment fallback: `FEEDIQ_OPENAI_API_KEY`, then `OPENAI_API_KEY`.

## Key handling

Keys are entered write-only. Once stored, the options page shows only:

```
set · fingerprint 3f9a1c2d   (source: file)
```

— the first 8 hex characters of the key's SHA-256. **No part of a key is ever
redisplayed**, by design: there is no reveal button and no partial masking to
squint at. If you have lost track of which key is installed, compare
fingerprints:

```sh
printf %s 'sk-ant-EXAMPLE-NOT-A-KEY' | shasum -a 256 | cut -c1-8
```

Two further rules:

- **A key is bound to the base URL it was saved for.** Change a provider's base
  URL and that provider's key is cleared and must be re-entered. A credential is
  never sent to an endpoint it was not entered for, not even by accident during
  a config edit. The same rule covers keys picked up from the environment
  (`ANTHROPIC_API_KEY`, `FIREWORKS_API_KEY`, `FEEDIQ_OPENAI_API_KEY` /
  `OPENAI_API_KEY`): they have no saved binding, so they are usable ONLY at the
  provider's own canonical endpoint, and never for `openai-compat`, which has
  none. Point a provider somewhere else and its environment key stops applying.
- Keys are stored only in `llm-keys.json` (0600) in the data directory. Never in
  the database, extension storage, argv, the LaunchAgent plist, logs or error
  bodies. Log lines and error bodies pass through `redactSecrets`, which strips
  every stored key for every provider, not just the active one.

Example placeholders in this repository look like `sk-ant-EXAMPLE-NOT-A-KEY` and
`fw_EXAMPLE`; CI fails on anything key-shaped.

## Binary resolution and the launchd PATH caveat

CLI binaries are resolved lazily, once per call, without a shell
(`execSync('which …')` is banned; FeedIQ walks `PATH` with `fs`):

1. `FEEDIQ_CODEX_BIN` / `FEEDIQ_CLAUDE_BIN` — an absolute path, highest
   precedence.
2. The `codexPath` / `claudePath` settings from the options page.
3. A `PATH` walk.

**The caveat that bites everyone:** launchd hands an agent only the system
directories, so a bridge installed as a LaunchAgent cannot find `codex` or
`claude` in `/opt/homebrew/bin` or `~/.local/bin` even though your terminal
can. `bridge/install/install.mjs` composes the agent's `PATH` from the
installing shell's `PATH` plus
`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` and writes it into the plist's
`EnvironmentVariables` for exactly this reason.

If you install the agent from a shell that did not have the CLI on its `PATH`,
or you move the binary later, `/health` reports `providerReady: false` with a
reason, and the options page surfaces that text. Two fixes, either works:

- Set an absolute path in the **codexPath** / **claudePath** field on the
  options page (survives reinstalls of the CLI in the same location), or
- re-run `node bridge/install/install.mjs` from a shell where `which codex` /
  `which claude` succeeds.

## Fact-check requires a CLI provider

`POST /factcheck` needs live web search, which FeedIQ only wires up through the
Codex and Claude Code CLIs. On any other provider the route answers **409** and
the options page disables the fact-check toggle with a note. If you want
fact-checks on a video, switch the provider first; grades already stored under
another provider stay valid and are not re-graded.

## Offline and test modes

`FEEDIQ_OFFLINE=1` — set by `npm test` and by CI — fails closed rather than
degrading: the provider layer refuses to spawn any binary not named by a
`FEEDIQ_*_BIN` variable, refuses any outbound `fetch` to a host other than
`127.0.0.1`, and throws loudly in both cases. That is what lets the test suite
exercise every provider path with fake CLIs and a local HTTP stub while
guaranteeing no real call, and no real spend, can escape.
