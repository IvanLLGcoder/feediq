# FeedIQ

**An intelligence layer for your YouTube feed — every video graded before you click.**

[![CI](https://img.shields.io/badge/CI-pending-lightgrey)](.github/workflows/ci.yml)
[![Chrome MV3](https://img.shields.io/badge/Chrome-MV3-lightgrey)](#quick-start)
[![Firefox MV3](https://img.shields.io/badge/Firefox-128%2B-lightgrey)](#quick-start)
[![License: MIT](https://img.shields.io/badge/License-MIT-lightgrey)](LICENSE)

<!-- badge URLs are placeholders until the repo has a public CI run -->

FeedIQ reads the transcript of the videos on your YouTube home page and grades
them with a model you choose, before you spend twenty minutes finding out the
video had nothing in it. Each tile gets a score chip, hovering shows a two-line
summary, and anything below your bar is marked as such. On a watch page you can
rate the video yourself on the same four axes — those ratings are what teach
FeedIQ where your bar actually is — and run a fact-check on demand.

It is a personal tool, not a recommendation engine: it judges the content in
front of you and never tries to guess what you should want next.

<!-- screenshot: graded home feed with score chips -->
<!-- ![Graded feed](docs/img/feed.png) -->

<!-- screenshot: hover tooltip with the four axes + TLDR -->
<!-- ![Tooltip](docs/img/tooltip.png) -->

<!-- screenshot: watch panel with rating rows and a fact-check result -->
<!-- ![Watch panel](docs/img/watch-panel.png) -->

## Features

- **Four grading axes → one IQ score.** *Insight* (does it stimulate thinking),
  *Depth* (substance per minute), *Craft* (did the creator do real work) and
  *Novelty* (how much is genuinely new to you), each 1–10, higher is better.
  Their average is the IQ chip on the tile: red below your threshold, amber in
  between, green above your "good" line.
- **TLDR tooltips.** Hover a chip for the four axes, a short glance at what the
  video visually is, and a 2–3 sentence summary — in the video's own language.
- **Watch-panel ratings that teach it your bar.** Rate a video on the same four
  axes, add a comment if you want; every five ratings FeedIQ refines a local
  profile that is injected into later grading prompts.
- **On-demand fact-checks.** A trust score plus per-claim issue pills (false,
  misleading, questionable, unverified) backed by live web search. Requires a
  CLI provider.
- **Shorts and live hiding.** One toggle; all hiding CSS is scoped so nothing
  else on the page is touched.
- **Bring your own model.** Codex CLI or Claude Code CLI on the subscription you
  already pay for, or the Anthropic API, Fireworks, or any OpenAI-compatible
  endpoint including routers.
- **Discuss with Claude.** One click copies the transcript plus a title/channel
  header to your clipboard and opens claude.ai — nothing else is copied.

## Architecture

```
  youtube.com tab                                            your machine
 ┌──────────────────────────────────┐
 │ content script                   │      transcript, one POST per video,
 │  scan tiles · chips · tooltips   │───┐  globally serialized ≥ 2 s apart
 │  watch panel · ratings           │   └─────> youtube.com /youtubei/get_panel
 └───────────────┬──────────────────┘
                 │  runtime port  {id, route, method, body}
                 ▼
 ┌──────────────────────────────────┐
 │ background  (SW / event page)    │
 │  closed route enum · pairing     │
 │  token · YouTube slot lock       │
 └───────────────┬──────────────────┘
                 │  HTTP  127.0.0.1:8490   X-FeedIQ-Token
                 ▼
 ┌──────────────────────────────────┐         ┌────────────────────────┐
 │ local bridge  (Node, zero deps)  │         │ chosen provider        │
 │  SQLite grades + transcripts     │────────>│  Codex CLI             │
 │  profile.md · keys 0600          │  prompt │  Claude Code CLI       │
 │  prompt builder · sanitizer      │<────────│  Anthropic API         │
 │  rate limit · concurrency        │   JSON  │  Fireworks             │
 └──────────────────────────────────┘         │  OpenAI-compatible     │
                                              └────────────────────────┘
```

Content scripts never talk to the bridge directly; every call goes through the
background over a long-lived port with a closed route enum. Details in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

You need Node ≥ 24 (the bridge uses the built-in `node:sqlite`) and at least one
provider — a Codex or Claude Code CLI you are already signed into is the
cheapest starting point.

**1. Build the extension**

```sh
npm ci
npm run build            # writes dist/chrome/ and dist/firefox/ (+ zips)
```

**2. Start the bridge**

```sh
npm run bridge           # 127.0.0.1:8490, data in ./data
```

On first run it prints a pairing token to the terminal — copy it. It is printed
only to an interactive terminal, never into a log; if you piped the output, read
it from `pairing-token` in the data directory instead. For an always-on bridge on
macOS, `node bridge/install/install.mjs` copies the bridge into the app data
directory and registers a LaunchAgent (`--dry-run` shows what it would do);
Linux gets printed systemd-user instructions. `node bridge/install/uninstall.mjs`
reverses it and keeps your data unless you pass `--purge`.

**3. Load the extension**

- **Chrome** — `chrome://extensions` → enable Developer mode → *Load unpacked* →
  select `dist/chrome/`.
- **Firefox** — `about:debugging#/runtime/this-firefox` → *Load Temporary
  Add-on…* → select `dist/firefox/manifest.json`. Firefox treats host
  permissions as optional: open the options page and use **Grant permissions**
  so the extension may reach `http://127.0.0.1/*`.

**4. Pair and pick a provider**

Open the options page, paste the pairing token, and confirm the health dot turns
green. Then choose a provider (and a model, or keep the default). API keys are
entered write-only and stored by the bridge, never by the extension; the UI only
ever shows a SHA-256 fingerprint of a stored key. Setup per provider is in
[docs/PROVIDERS.md](docs/PROVIDERS.md).

Then open youtube.com. The first tiles grade automatically; the rest get a ✨
button.

## Providers

| Provider | How it bills | Default model | Fact-check | Notes |
|---|---|---|---|---|
| **Codex CLI** | your existing subscription | `gpt-5.6-luna` | yes | persistent `codex mcp-server` fast path, `codex exec` fallback |
| **Claude Code CLI** | your existing subscription | `haiku` | yes | headless `claude -p --output-format json` |
| **Anthropic API** | per token, your key | `claude-opus-5` | no | Messages API |
| **Fireworks** | per token, your key | `accounts/fireworks/models/deepseek-v4-flash-0731` | no | OpenAI-compatible preset |
| **OpenAI-compatible** | depends on the endpoint | your choice | no | any `https://` base URL, including routers |

Fact-check needs live web search, which only the two CLI providers can do here;
the toggle is disabled for the others.

## Privacy

FeedIQ stores everything locally — grades, transcripts, profile and keys never
leave your machine except through the provider you choose. What leaves depends
on that choice: CLI providers (Codex, Claude Code) send transcripts through your
existing subscription; Anthropic / Fireworks / custom endpoints send the
transcript, your learned profile and recent interest titles to that API;
fact-check additionally issues live web searches derived from the transcript;
the Discuss button copies the transcript to your clipboard and opens claude.ai.

The per-provider breakdown, what the log file records, and how ratings feed the
profile are in [docs/PRIVACY.md](docs/PRIVACY.md).

## Development

```sh
npm test                       # node:test, offline and sandboxed
npm run build:chrome           # dist/chrome/
npm run build:firefox          # dist/firefox/
npm run build                  # both + dist/feediq-<target>-<version>.zip
node bridge/server.js --port 8490 --data-dir ./data
```

- The bridge has **zero npm dependencies** and runs on plain Node ≥ 24;
  `esbuild` is the only devDependency, used to bundle the four extension
  entry points.
- `npm test` runs with `FEEDIQ_OFFLINE=1 FEEDIQ_TEST=1`: the provider layer
  refuses to spawn any binary not named by a `FEEDIQ_*_BIN` variable and refuses
  outbound requests to anything but `127.0.0.1`. Tests use fake CLIs and a local
  HTTP stub, never a real model.
- CI additionally scans for leaked keys, absolute home paths, banned CLI flags
  and `innerHTML` in extension code.
- Example placeholders in docs and tests look like `sk-ant-EXAMPLE-NOT-A-KEY`
  and `fw_EXAMPLE` — never paste a real key into this repo.

## Roadmap

- An X/Twitter sibling using the same bridge and grading axes.
- Safari support via the Chrome-to-Safari extension converter.
- An eval harness: a fixed transcript set, graded across providers, to keep
  rubric changes honest.

## License

MIT — see [LICENSE](LICENSE).
