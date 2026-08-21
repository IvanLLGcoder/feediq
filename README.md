<h1 align="center">FeedIQ</h1>

<p align="center">
  <b>Every YouTube video graded before you click.</b><br>
  Chrome · Firefox · Safari (userscript) — with a local bridge that never leaves your machine.
</p>

<p align="center">
  <a href="https://github.com/IvanLLGcoder/feediq/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/IvanLLGcoder/feediq/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/IvanLLGcoder/feediq/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/IvanLLGcoder/feediq?sort=semver"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/IvanLLGcoder/feediq"></a>
  <img alt="Node 24+" src="https://img.shields.io/badge/node-%E2%89%A524-informational">
</p>

<p align="center">
  <img src="docs/img/hero.png" alt="A YouTube watch page: FeedIQ has replaced the description with a score line, a summary and rating rows, and each recommendation in the sidebar carries a score chip" width="880">
</p>

<p align="center">
  <sub>A real run: the watch panel has replaced the description, and every
  recommendation carries the score FeedIQ gave it from its transcript.</sub>
</p>

FeedIQ reads the transcript of the videos on your YouTube pages and grades them
with a model **you** choose, before you spend twenty minutes finding out the
video had nothing in it. Each tile gets a score chip; hovering shows the four
axes and a two-line summary; on a watch page you can rate the video yourself,
and those ratings are what teach FeedIQ where your bar actually is.

It is a personal tool, not a recommendation engine. It judges the content in
front of you and never tries to guess what you should want next.

> [!IMPORTANT]
> **FeedIQ needs a local bridge running on your own machine.** The browser part
> is just the interface. The bridge holds the database, the prompts and your
> provider credentials — which is exactly why no API key ever enters your
> browser. It listens on `127.0.0.1` only. Setup is two commands, below.

---

## Quick start

**1. Start the bridge** (Node ≥ 24 — the bridge uses the built-in `node:sqlite`
and has no npm runtime dependencies):

```sh
git clone https://github.com/IvanLLGcoder/feediq
cd feediq
npm ci
npm run bridge
```

It prints a **pairing token** on first start. Keep it; the client needs it once.

To have it start with your machine instead: `npm run bridge:install`
(macOS LaunchAgent; `npm run bridge:uninstall` reverses it).

**2. Install a client.**

<details open>
<summary><b>Safari</b> — userscript</summary>

Install a userscript manager ([Userscripts for
Safari](https://github.com/quoid/userscripts) is the one this is tested
against), then open
[`feediq.user.js`](https://github.com/IvanLLGcoder/feediq/releases/latest/download/feediq.user.js)
and let the manager take it. Reload any open YouTube tab — a userscript only
attaches on a fresh page load.

Build it yourself instead: `node tools/build.mjs --target=userscript` →
`dist/userscript/feediq.user.js`.
</details>

<details>
<summary><b>Chrome / Chromium / Edge</b> — unpacked extension</summary>

Download `feediq-chrome-<version>.zip` from
[Releases](https://github.com/IvanLLGcoder/feediq/releases/latest) and unzip it,
or build it: `node tools/build.mjs --target=chrome`.

Then `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
select `dist/chrome`.

Not on the Chrome Web Store: a store listing cannot ship the local bridge, and
half a product is worse than a clear README.
</details>

<details>
<summary><b>Firefox</b> — temporary add-on</summary>

Download `feediq-firefox-<version>.zip` or build it:
`node tools/build.mjs --target=firefox`.

Then `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** →
select `dist/firefox/manifest.json`. Firefox asks for loopback access from the
options page, not at install time, so you can decline it and still read the
code.
</details>

**3. Pair it.** Open FeedIQ's settings — the gear button on YouTube for the
userscript, the toolbar icon for the extension — paste the pairing token, and
pick a provider.

**4. Pick a model.** A CLI you are already signed into is the cheapest start:
Codex CLI or Claude Code CLI, billed to a subscription you already pay for. Or
give it an Anthropic, Fireworks or any OpenAI-compatible endpoint and key. See
[docs/PROVIDERS.md](docs/PROVIDERS.md).

---

## What it does

**Four axes, one number.** *Insight* — does it make you think. *Depth* —
substance per minute. *Craft* — did the creator do real work. *Novelty* — how
much of it is actually new **to you**. Each 1–10, higher is better; their mean
is the IQ chip on the tile: red below your threshold, amber between, green above
your good line.

<p align="center">
  <img src="docs/img/chip-tooltip.png" alt="Hovering a score chip shows the four axes, the composite, a glance at what the video visually is, and a two-line summary" width="880">
</p>

**A watch panel that replaces the description.** Scores, the summary, and the
original description one click away.

**Ratings that teach it your bar.** Rate a video on the same four axes, add a
comment when the number does not capture it. Every five ratings, FeedIQ rewrites
a local profile that later grading prompts read. A fresh install grades like a
stranger; twenty honest ratings later it grades much more like you.

<p align="center">
  <img src="docs/img/watch-panel.png" alt="The watch panel: score line, summary, four rating rows, a comment box, Discuss with Claude, Fact-check, and a link back to the original description" width="820">
</p>

**On-demand fact-checks.** A trust score and per-claim pills — false,
misleading, questionable, unverified — backed by live web search. Requires a CLI
provider, because that is what can search.

**Shorts and live hiding**, one toggle, scoped so nothing else on the page moves.

**Discuss with Claude.** One click copies the transcript plus a title and
channel header and opens a new chat. Nothing else is copied, and nothing is sent
for you.

---

## Privacy

FeedIQ has no servers of its own. There is no account, no telemetry and no
analytics, and the bridge talks to exactly one outside service: the model
provider you configured yourself.

Two other things do leave the browser, both because you asked for them: FeedIQ
fetches transcripts from youtube.com, using your own session, the same way the
site's transcript panel does — and "Discuss with Claude" opens claude.ai in a new
tab after putting the transcript on your clipboard. Nothing is sent to the author
of this project, ever.

| What | Where it goes |
|---|---|
| Video ids, titles, channels, transcripts | Your machine — SQLite in your user data directory |
| Your ratings and the profile they build | Your machine, same database and a plain `profile.md` you can read |
| A transcript request | **youtube.com**, with your own session — the same call the site's transcript panel makes |
| The grading prompt: a sampled transcript, title, channel, your profile | **Your chosen provider**, and nowhere else |
| Provider API keys | `llm-keys.json` beside the database, mode 0600 — never the browser, never the database, never a log |
| Anything at all | Never to the author of this project |

Full detail — including exactly what a prompt contains and what is retained —
in [docs/PRIVACY.md](docs/PRIVACY.md). Every permission is mapped to the one
feature that needs it in [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

---

## How it works

```
  youtube.com tab                                            your machine
 ┌──────────────────────────────────┐
 │ client                           │      transcript, one POST per video,
 │  scan tiles · chips · tooltips   │───┐  globally serialized ≥ 2 s apart
 │  watch panel · ratings           │   └─────> youtube.com /youtubei/get_panel
 └───────────────┬──────────────────┘
                 │  one transport per client, one protocol
                 │  extension: runtime port → background
                 │  userscript: GM.xmlHttpRequest
                 ▼
 ┌──────────────────────────────────┐         ┌────────────────────────┐
 │ local bridge  (Node, zero deps)  │         │ chosen provider        │
 │  SQLite grades + transcripts     │────────>│  Codex CLI             │
 │  profile.md · keys 0600          │  prompt │  Claude Code CLI       │
 │  prompt builder · sanitizer      │<────────│  Anthropic API         │
 │  rate limit · concurrency        │   JSON  │  Fireworks             │
 └──────────────────────────────────┘         │  OpenAI-compatible     │
   127.0.0.1:8490, pairing token              └────────────────────────┘
```

Three clients, one backend. The only thing that differs between Chrome, Firefox
and the Safari userscript is the transport — the bridge is never told which one
it is talking to. Details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the
pinned contract is [docs/SPEC.md](docs/SPEC.md).

---

## Something is wrong

Start here: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md). The two commands
at the top of it explain most first-run problems.

Then: [open an issue](https://github.com/IvanLLGcoder/feediq/issues/new/choose),
or read [SUPPORT.md](SUPPORT.md) for which kind. Security problems go through
[SECURITY.md](SECURITY.md), never a public issue.

## Development

```sh
npm ci
npm test                              # hermetic: no network, no provider spawned
npm run bridge                        # local bridge, throwaway data in ./data
node tools/build.mjs --target=all     # chrome + firefox + userscript
```

Builds are unminified on purpose — you should be able to read what you are
running. [CONTRIBUTING.md](CONTRIBUTING.md) has the full loop and the six rules
that are not negotiable.

## License

[MIT](LICENSE).
