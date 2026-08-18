# FeedIQ — build specification (v1)

FeedIQ is a browser extension (Chrome + Firefox, Manifest V3) plus a local Node
bridge that acts as an intelligence layer for the YouTube feed: every video is
graded from its transcript BEFORE you click it, tiles get score chips, hover
shows a TLDR, low-scoring videos are flagged, Shorts/lives can be hidden, and a
watch-page panel adds ratings + on-demand fact-checks. All inference runs
through the user's own LLM access (Codex CLI, Claude Code CLI, Anthropic API,
Fireworks, or any OpenAI-compatible endpoint). Everything is local: the only
network calls are to youtube.com (from the page context) and to the loopback
bridge, which talks to the chosen provider.

This is a clean-room rewrite of a proven Safari userscript prototype. The
reference implementation lives at:

    /Users/ivandyuka/Desktop/vibe code/yt-feed-iq/        (READ-ONLY reference)

Builders MUST read the referenced files before implementing, and MUST NOT
modify anything under that path. Its PROGRESS.md documents lessons that each
cost real debugging time; they are folded into this spec as invariants.

## Product principle

Content quality first. Topic/channel affinity must never raise a grade by
itself, and unfamiliar subject matter must never lower one. A favorite-topic
rehash should lose to an unexpected video with real substance.

## Grading axes (RENAMED — public-facing, do not use old names)

All four axes are integers 1–10, HIGHER = BETTER (uniform polarity — this is a
deliberate change from the prototype, whose "slop" axis was inverted):

| New name  | JSON key | Meaning | Ported from |
|-----------|----------|---------|-------------|
| Insight   | `insight` | How much it stimulates the viewer's brain: new ideas, perspectives, mental models. Entertainment as a vehicle for substance counts; empty entertainment does not. | old `usefulness` (brain-stimulation framing, prompt v3) |
| Depth     | `depth`   | Substance per minute; no padding, no filler. | old `density` |
| Craft     | `craft`   | Did the creator do real work: research, firsthand investigation, originality. "Could a chatbot paraphrase produce this?" scores LOW. | old `slop`, **polarity inverted** |
| Novelty   | `novelty` | How much genuinely NEW the viewer gets (ideas, viewpoints, information). Orthogonal to craft: novelty judges WHAT is said, craft judges whether the CREATOR worked for it. | old `novelty` |

Composite: `iq = (insight + depth + craft + novelty) / 4`, one decimal,
computed by the BRIDGE and returned in the grade (single source of truth).

Extras (unchanged semantics, renamed keys): `listenable` (bool — works as
audio-only), `glance` (3–8 words, what the video visually is; old `look`),
`tldr` (2–3 sentences). `glance`/`tldr` are written in the VIDEO'S OWN
LANGUAGE; JSON keys and enums stay English.

Words to avoid everywhere (code, UI, docs): "slop", "brain rot", "usefulness",
"density". UI copy for filtered videos: "below your bar", "filtered".

### Rubric porting instructions (I1)

The calibrated rubric is the project's most valuable IP after the transcript
route. Port it from `buildPrompt` in the reference `bridge/server.js`,
translating names and inverting the craft bands:

- insight keeps the prompt-v3 brain-stimulation framing verbatim in spirit
  (new ideas/perspectives count without actionable payoff; novelty is relative
  to the viewer; outside-home-domain material stimulates MORE).
- craft bands = old slop anchor bands inverted and rewritten positively:
  firsthand WORK floors craft at 7 (old: caps slop at 4); personal
  vlogs/anecdotes without investigation stay ≤5; reserve ≤3 for "no original
  contribution / chatbot-paraphrasable"; when torn, pick the HIGHER craft
  (benefit of the doubt to the creator — same semantic as old "torn → lower
  slop").
- Keep: MEASURED FACTS block (word count + words/min vs ~140–160 baseline,
  "evidence, not a verdict"), profile injection, interests as a "WEAK hint …
  NEVER an automatic boost", output-language rule, strict-JSON output contract
  with extract-and-retry-once parsing and NO retry on timeout.
- `GRADE_VERSION = 1`, `TRANSCRIPT_VERSION = 1` (fresh project; keep the lazy
  re-grade machinery: version-mismatched rows are cache misses refreshed on
  encounter, never batch re-graded).

## Repository layout

```
feediq/
├── README.md                      # I7 — GitHub-facing
├── LICENSE                        # scaffold (MIT)
├── package.json                   # scaffold; I5 owns scripts/devDeps after
├── docs/
│   ├── SPEC.md                    # this file (orchestrator-owned)
│   ├── ARCHITECTURE.md            # I7
│   ├── PRIVACY.md                 # I7
│   ├── PROVIDERS.md               # I7
│   └── RESEARCH.md                # research phase findings (platform facts)
├── extension/
│   ├── manifest.base.json         # I5
│   ├── manifest.chrome.json       # I5 (overrides merged over base)
│   ├── manifest.firefox.json      # I5
│   ├── icons/                     # I5 (generated)
│   └── src/
│       ├── content/               # I2 — isolated-world UI (entry: main.js)
│       │   ├── main.js  scanner.js  chips.js  tooltip.js  watch-panel.js
│       │   ├── rating.js  interest.js  discuss.js  toast.js  styles.css
│       ├── yt/                    # I3 — YouTube data layer
│       │   ├── context.js  transcript.js  queue.js
│       ├── background/            # I3 — service worker / event page
│       │   └── main.js
│       ├── shared/
│       │   ├── messages.js        # I3 — message contract (exact shape below)
│       │   ├── bridge-client.js   # I3 — content-side bridge wrapper
│       │   └── prefs.js           # I4 — extension prefs (exact shape below)
│       ├── options/               # I4 — options.html/js/css
│       └── popup/                 # I4 — popup.html/js/css
├── bridge/
│   ├── server.js                  # I1 — thin entry (arg parsing, wiring)
│   ├── lib/                       # I1
│   │   ├── db.js  migrations.js  settings.js  keys.js  security.js
│   │   ├── grades.js  profile.js  factcheck.js  transcript-trim.js
│   │   └── providers/ index.js  codex.js  claude.js  anthropic.js  openai-compat.js
│   └── install/                   # I5 — install.mjs, uninstall.mjs, plist template
├── tools/                         # I5 — build.mjs, gen-icons.mjs
├── test/                          # I6 — node:test suites + fake provider CLIs
└── .github/workflows/ci.yml      # I5
```

File ownership is STRICT: each stream writes only its own files (plus nothing
under another stream's directories). Cross-stream needs are covered by the
pinned interfaces below — code against them, do not peek at in-progress files.

## Extension architecture

### Content script (isolated world, `*://www.youtube.com/*`)

One content script bundle. It does DOM scanning + UI, and it performs the
YouTube transcript fetches itself: the proven technique needs only inline
`<script>` text (ytcfg context — NEVER `window.ytcfg`, dead in isolated
world), `document.cookie` (SAPISID → SAPISIDHASH), and same-origin `fetch` —
all available to an MV3 content script in Chrome. RESEARCH-PENDING (R1/R2):
whether Firefox content-script `fetch` sends first-party cookies same-origin;
if not, fallback is a tiny MAIN-world injected fetch helper via
`scripting.executeScript({world:'MAIN'})` messaging back over CustomEvent.
Design for the content-script path; isolate the actual `fetch` call inside
`yt/transcript.js` so the fallback swaps one function.

### The transcript route (crown jewel — do not regress)

One POST per video to `/youtubei/v1/get_panel?prettyPrint=false`:
panelId `PAmodern_transcript_view`, params = base64url of bytes
`AA 09 0F 0A 0B` + videoId + `18 02`, context parsed from inline script text,
classic single SAPISIDHASH from `document.cookie`. Response segments:
`transcriptSegmentViewModel { simpleText, timestamp }`. Reference:
`yt-api.js` in the read-only repo — port it faithfully. DEAD ENDS (verified,
do not retry): legacy `get_transcript` (400 even in-browser), timedtext
`captionTracks` (pot-gated, tokens content-bound).

### Background (service worker on Chrome, event page on Firefox)

Sole owner of bridge HTTP. Content/options/popup send runtime messages; the
background fetches `http://127.0.0.1:<port>` (host permission `http://127.0.0.1/*`)
and replies. Written as one bundled classic script that works in both runtimes
(`globalThis.browser ?? chrome`; no top-level `await`; re-entrant listeners —
Chrome may kill and restart the SW at any time, so no in-memory state that
can't be rebuilt lazily).

### Messaging contract (`shared/messages.js`, owned by I3 — exact)

```js
export const MSG = {
  BRIDGE_REQUEST: 'feediq:bridge-request',   // {type, path, method?='POST', body?}
  PING:           'feediq:ping',             // liveness probe → {ok:true}
};
// BRIDGE_REQUEST reply: {ok:true, status, data} | {ok:false, status?, error}
```

`shared/bridge-client.js` (I3 — exact exports):

```js
export class BridgeError extends Error {}       // .status, .body
export async function bridgePost(path, body) {} // resolves data | throws BridgeError
export async function bridgeGet(path) {}
```

Timeouts: 180 s per bridge request (grades can take ~15–40 s; fact-checks
longer). Content-side callers retry transport failures with exponential
backoff (8 s ×2, max 3 tries for grade errors; unlimited slow retry only for
transport-level failures), ported from the prototype.

### Prefs (`shared/prefs.js`, owned by I4 — exact)

```js
export const DEFAULT_PREFS = {
  enabled: true, bridgePort: 8490, threshold: 5.5, autoGradeCount: 12,
  hideShorts: true, showWatchPanel: true, factcheckEnabled: true,
};
export async function getPrefs() {}        // merged over defaults
export async function setPrefs(patch) {}
export function onPrefsChanged(cb) {}      // storage.onChanged filtered
```

Stored in `storage.local`. API keys are NEVER stored in extension storage —
they go to the bridge (below).

### Content UI (I2) — feature parity with the prototype

- Feed: first `autoGradeCount` tiles auto-grade; the rest get a ✨ analyze
  button. Chip shows `iq` (green/amber by threshold; red ✗ below threshold).
  `🔊` on the chip when good AND listenable (never on below-threshold chips).
  Hover tooltip: four axes, glance, TLDR. Shorts + lives hidden when
  `hideShorts` (CSS `:has` + locale-aware LIVE badge fallback).
- Watch page: panel replaces the description (toggle restores), native
  styling via `--yt-spec-*` tokens (auto light/dark). Four 1–10 axis rating
  rows + optional comment (saved on click/Enter/blur) → `POST /rate`.
  Fact-check button → trust pill (green/amber/red N/10) + issue pills
  (hover = paragraph tooltip, click = inline expand). Sidebar tiles get
  chips (cache + button, no auto-grade).
- "💬 Discuss with Claude" button: copies context header + full transcript to
  clipboard (navigator.clipboard → hidden-textarea fallback) and opens
  claude.ai/new; toast on popup-block. Filter out only `null` lines, never `''`.
- Watch Later = weak interest signal: observe ADD clicks only (hover-clock
  overlay, three-dot save item via a 30 s-fresh last-menu-source tile —
  dropdowns render detached — and the watch-page save dialog). The playlist
  itself is NEVER read. → `POST /interest`.
- Run-once guard: `data-fiq-active` on `<html>` + 10 s heartbeat
  (`data-fiq-beat`). All injected attributes/classes use the `fiq` prefix.

DOM lessons carried as law (see prototype `userscript-main.js` for selectors):
scan scheduling is a THROTTLE, never a debounce (YouTube mutates
continuously); never `capture:true` scroll listeners on window; Polymer
recycles tile DOM across navigations — revalidate chip↔href on every scan
(worst in the watch sidebar); no innerHTML anywhere (Trusted Types),
`createElement` only.

### Options page (I4)

Sections:
1. **Bridge** — port (default 8490), live health indicator (`GET /health` via
   background), copy-paste install commands, and (Firefox) a "grant
   permissions" button wired to `permissions.request` (RESEARCH-PENDING R1:
   exact Firefox MV3 host-permission grant flow — content-script matches and
   localhost may both need explicit user grants).
2. **Intelligence provider** — radio: Codex CLI / Claude Code CLI /
   Anthropic API / Fireworks / OpenAI-compatible (custom base URL + model).
   Per-provider model field with sensible default; API-key input (write-only
   password field; saved via bridge `POST /settings`; the bridge returns keys
   MASKED and the UI never redisplays them). Short setup help per provider
   (one paragraph + `npm i -g` / login command; details in docs/PROVIDERS.md).
   Note shown for CLI providers: billed to the user's existing subscription.
3. **Grading** — threshold slider, auto-grade count, hideShorts,
   showWatchPanel, factcheckEnabled toggles.

Vanilla HTML/CSS/JS, small and clean, dark-mode aware
(`prefers-color-scheme`). The popup (I4): enabled toggle, bridge status dot,
current threshold, "Options" link.

## Bridge (I1)

Zero-npm-dependency Node (>=22; uses `node:sqlite`, `node:test` for tests).
Listens on `127.0.0.1:8490` (flag `--port`, env `FEEDIQ_PORT`). Data dir:
`~/Library/Application Support/feediq/` on macOS, else
`$XDG_DATA_HOME/feediq` or `~/.local/share/feediq` (flag `--data-dir`; tests
use temp dirs). Files: `feediq.db`, `profile.md`, `llm-keys.json` (0600),
`bridge.log`.

### HTTP API

| Route | Body | Returns |
|---|---|---|
| `GET /health` | — | `{ok, version, provider, model, gradedCount}` |
| `POST /grades` | `{ids:[videoId]}` | `{grades:{id: grade\|null}}` cache-only, instant |
| `POST /grade` | `{videoId, title, channel, url, durationSec?, transcript:{text, segments?}}` | full grade (below); persists normalized transcript; in-flight dedup per id |
| `POST /rate` | `{videoId, insight?, depth?, craft?, novelty?, comment?}` | `{ok}`; every 5 rated videos → deferred (90 s) profile refine |
| `POST /interest` | `{videoId, title}` | `{ok}` |
| `POST /factcheck` | `{videoId}` | `{trust, issues:[{label, summary, detail}]}` (uses stored transcript; CLI providers only — 409 with a clear error otherwise) |
| `GET /settings` | — | provider config, keys masked (`sk-…abcd`) |
| `POST /settings` | `{provider, models?, keys?}` | applies next call, no restart |

Grade object: `{videoId, iq, insight, depth, craft, novelty, listenable,
glance, tldr, model, gradeVersion, cached}`.

### Security (port the prototype's hardening verbatim, then extend)

Bind loopback only; validate Host; JSON POSTs only; NO wildcard CORS. Origin
allowlist: `https://www.youtube.com`, `chrome-extension://*`,
`moz-extension://*`, `safari-web-extension://*` (the Safari lesson
generalizes: extension contexts send their own scheme, not the page origin) —
plus no-Origin for CLI/curl on /health and /settings from localhost. URL
parsing inside try/catch; malformed input → 400 never 500. API keys ONLY in
`llm-keys.json` (0600) beside the DB, never in the DB (it gets copied for
evals), returned masked, scrubbed from error paths (`redactSecrets`).
Validate `Number.isFinite` before storing any number (node:sqlite binds NaN
as NULL; a NULL that doubles as a schema marker causes infinite re-grades).
Idempotent `ALTER TABLE` migrations only.

### Providers (`lib/providers/`)

`runLLM(prompt, {effort, schema, task})` is the single routing entry.

- **codex.js** — port from prototype: persistent `codex mcp-server` child
  (stdio JSON-RPC `tools/call codex`, auto-respawn, 5-min cooldown →
  `codex exec` fallback with `--output-schema`; `FEEDIQ_CODEX_MCP=0`
  disables). `codex exec` children: prompt via explicitly-ended stdin pipe
  (argv fails on long transcripts; open pipe hangs). Per-call overrides:
  effort medium, `notify=[]`, `mcp_servers={}`. Default model `gpt-5.6-luna`.
- **claude.js** — NEW: Claude Code CLI headless. `claude -p --output-format
  json --model <model>` with prompt on ended stdin; parse the JSON envelope's
  `result`. Default model `haiku`. Fact-check: allow web search via the
  narrowest tool-allowlist flag the local CLI supports. VERIFY flags against
  `claude --help` on this machine before finalizing; tests use a fake CLI so
  CI stays hermetic.
- **anthropic.js / openai-compat.js** — port from prototype (Messages API
  with `output_config.format`; OpenAI-compatible `response_format`
  json_object — Fireworks is just openai-compat with a preset base URL;
  default `accounts/fireworks/models/deepseek-v4-flash-0731` — bare
  `deepseek-v4-flash` is GONE from the catalog, 404s). Env fallbacks
  `ANTHROPIC_API_KEY` etc. exist but launchd has no shell env — the options
  UI is the primary path.
- Model output contract everywhere: strict-JSON prompt + extract-and-retry-
  once parse; NO retry on timeout. Fact-check runs on codex or claude only
  (needs live web); `POST /settings` rejects factcheck-incompatible combos
  with a clear message rather than failing later.

### Profile & refine (port)

`profile.md` with learned-section markers; every 5 ratings → refine (deferred
90 s; comments weighed above score deltas); read per grade (no restart).
Grade prompts inject the profile + 15 most recent interest titles.

## Hard invariants (violating any of these fails review)

1. YouTube API calls SERIALIZED ~2 s apart through one queue (`yt/queue.js`),
   feed AND watch flows. Never fan out against YouTube.
2. No innerHTML / insertAdjacentHTML in any content code (Trusted Types).
3. CLI provider children: prompts through an explicitly ended stdin pipe.
4. Bridge: zero npm deps; idempotent migrations; lazy re-grades only.
5. All bridge HTTP from extension contexts goes through the background
   (content scripts must not fetch localhost — mixed content).
6. Keys never in the DB, extension storage, logs, or error messages.
7. Old repo is read-only reference; live Safari deployment stays untouched
   (hence port 8490 and app-dir `feediq`, distinct from the prototype's).

## Build & CI (I5)

- `tools/build.mjs --target=chrome|firefox|all`: esbuild-bundle entries
  (content, background, options, popup) into `dist/<target>/`, deep-merge
  `manifest.base.json` + per-target overlay, copy static assets, then zip to
  `dist/feediq-<target>-<version>.zip`. esbuild is the ONLY dependency
  (devDependency).
- `tools/gen-icons.mjs`: generate 16/32/48/128 PNGs (flat rounded square,
  "IQ" glyph) in pure Node (zlib + hand-built PNG chunks — no canvas dep).
- Manifests: Chrome gets `background.service_worker`; Firefox gets
  `background.scripts` + `browser_specific_settings.gecko` (id
  `feediq@ivandyuka.dev`, `strict_min_version` per R1). Permissions:
  `storage`, `clipboardWrite`; host permissions `*://www.youtube.com/*`,
  `http://127.0.0.1/*`. Adjust per research findings in docs/RESEARCH.md.
- `bridge/install/install.mjs`: copy bridge to the data dir, write launchd
  plist from template (`com.feediq.bridge`), `launchctl bootstrap`; launchd
  cannot read ~/Desktop (TCC) — that's WHY it copies. `uninstall.mjs`
  reverses. Linux: print systemd-user instructions (documented, not
  automated).
- CI: GitHub Actions — Node 22: `npm ci`, `npm test`, `node tools/build.mjs
  --target=all`, upload zips as artifacts.
- package.json scripts: `build`, `build:chrome`, `build:firefox`, `test`,
  `bridge` (run local, dev data dir `./data`), `bridge:install`.

## Tests (I6, `node:test`)

- Bridge integration: boot server on an ephemeral port with a temp data dir
  and PATH-shimmed FAKE `codex` and `claude` CLIs (record args, emit canned
  JSON) + a local fake OpenAI-compatible HTTP server. Cover: grade happy
  path (+iq math, +cache hit, +in-flight dedup), grades batch, rate → 5th
  triggers deferred refine (fake timers or short defer via env), settings
  round-trip with key masking, origin allowlist (extension origins pass,
  evil origins 403), malformed JSON → 400, factcheck rejected on HTTP
  providers, NaN guard.
- Unit: transcript-trim sampling, prompt builder (axis names + language
  rule + interests hint present), strict-JSON parser (retry-once, no
  timeout retry), `yt/queue.js` serialization ≥2 s spacing (fake timers),
  params builder for the transcript route (base64url golden vector against
  a known videoId from the reference samples/).
- Contract: message shapes in `shared/messages.js` match this spec.

## Style

Plain modern ESM JavaScript everywhere (no TypeScript, no framework), small
modules, JSDoc on exported functions, `node:` prefixed core imports.
Comments explain constraints, not narration; English throughout. UI copy:
short, neutral, no hype.

## Acceptance (global)

`npm ci && npm test` green; `node tools/build.mjs --target=all` produces two
loadable dists + zips; `node --check` passes on every source file; grep finds
no banned old axis names in extension/, bridge/, README (docs/SPEC.md is the
one allowed place); no `innerHTML` under extension/src.
