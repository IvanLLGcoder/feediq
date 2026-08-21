# Architecture

FeedIQ is one backend and three clients. The clients know about YouTube's DOM
and network shape; the bridge knows about storage, prompting and providers.
They meet at one HTTP surface on `127.0.0.1:8490`, authenticated by a pairing
token.

The split exists for three reasons: model credentials never enter the browser,
transcripts and grades survive browser restarts, and the expensive,
long-running work — a grade can take minutes — happens outside a service worker
the browser is free to kill.

The three clients are a Chrome MV3 extension, a Firefox MV3 extension and a
Safari userscript. **Only the transport differs.** Everything above it —
scanning, chips, tooltips, the watch panel, ratings, the transcript route, the
retry and backoff rules — is the same code, compiled three ways. The bridge is
never told which client it is talking to, and has no branch that depends on it;
that is the property that keeps three clients honest against one backend.

```
  youtube.com tab                                       your machine
 ┌────────────────────────────────┐
 │ content modules (shared)       │  transcript fetch, one slot at a time
 │  scanner · chips · tooltip     │──────────────> youtube.com  InnerTube
 │  watch-panel · rating · offline│                /youtubei/v1/get_panel
 │  interest · discuss · toast    │
 └───────────────┬────────────────┘
                 │ runtime/client-runtime.js   (the only platform seam)
         ┌───────┴────────┐
         │                │
  extension-runtime   userscript-runtime
   runtime port        GM.xmlHttpRequest
   storage.local       GM.get/setValue
   background YT_SLOT  navigator.locks
         │                │
         └───────┬────────┘
                 │ HTTP 127.0.0.1:8490, X-FeedIQ-Token
                 ▼
 ┌────────────────────────────────┐        ┌──────────────────────┐
 │ bridge (Node ≥24, zero deps)   │        │ provider             │
 │  routes · security · limiter   │───────>│ codex / claude CLI   │
 │  grades · profile · factcheck  │ prompt │ anthropic            │
 │  db (node:sqlite) · keys       │<───────│ openai-compat (incl. │
 └────────────────────────────────┘  JSON  │ fireworks)           │
   ~/Library/Application Support/          └──────────────────────┘
   feediq/  (0700)
```

## Module map

Mirrors the repository layout; each directory is owned end to end by one
concern.

### Clients (`extension/src/`)

The directory is still called `extension/` because that is what most of it
builds into; three of its subdirectories decide which client you get.

| Path | Responsibility |
|---|---|
| `content/main.js` | shared entry: run-once lock, prefs, navigation, scan throttle, queues |
| `content/scanner.js` | finds tiles, schedules grading, owns the auto-grade budget |
| `content/chips.js` | chip rendering, band colours, confidence gating, chip↔href revalidation |
| `content/tooltip.js` | hover card: four axes, glance, TLDR |
| `content/watch-panel.js` | replaces/restores the watch-page description node |
| `content/rating.js` | four rating rows + comment → `POST /rate` |
| `content/interest.js` | Watch Later *add* observation → `POST /interest` |
| `content/discuss.js` | clipboard payload + `claude.ai` handoff |
| `content/offline.js` | the bridge-offline circuit breaker and its single page notice |
| `content/reliability.js` | retry classification: permanent vs transient, page-scoped auto eligibility |
| `content/toast.js` | transient status messages |
| `content/styles.css` | plain stylesheet, all rules under `.fiq-*` / `html[data-fiq-*]` |
| `yt/context.js` | INNERTUBE context parsed from inline `<script>` text |
| `yt/transcript.js` | `fetchTranscript(videoId)` — the transcript route |
| `runtime/client-runtime.js` | **the seam.** The only platform dependency any content module imports. Contains no platform API itself. |
| `runtime/extension-runtime.js` | its extension implementation: runtime port, `storage.local`, background YT slot, MAIN-world escalation |
| `runtime/userscript-runtime.js` | its userscript implementation: `GM.xmlHttpRequest`, `GM.get/setValue`, Web Locks YT slot. The only file in the repo allowed to name `GM.*`, enforced by a test. |
| `shared/protocol.js` | `ROUTES`, `ERR`, `TIMEOUTS` — platform-neutral |
| `shared/bridge-errors.js` | `BridgeError`, permanence test, user-facing copy — platform-neutral |
| `shared/pref-model.js` | defaults, key whitelist, type validation — platform-neutral, no storage |
| `shared/constants.js` | `DEFAULT_BRIDGE_PORT` |
| `shared/messages.js` | extension-only: `PORT_NAME`, `MSG.*` |
| `background/main.js` | port server, closed route enum, sender privilege split, YT slot lock |
| `settings/controller.js` | settings behaviour: load, validate, save, health, provider readiness — no DOM |
| `settings/view.js` | the settings DOM, built with `createElement`/`textContent` only |
| `entries/*.js` | extension entry points: install the extension runtime, then start a surface |
| `userscript/main.js` | userscript entry: verify GM APIs, inject CSS, mount the gear + modal, start |
| `options/`, `popup/` | the extension's own settings shells around the shared controller |

Extension content scripts run in the isolated world and never fetch the bridge:
the background is the only holder of the pairing token, which is what makes the
privilege split below meaningful. A userscript has no background context, so it
holds its token in GM storage and enforces the same closed route enum itself,
in one module, before any I/O.

### Bridge (`bridge/`)

| Path | Responsibility |
|---|---|
| `server.js` | thin entry: argv/env, listen, request dispatch |
| `lib/db.js`, `lib/migrations.js` | `node:sqlite` handle; idempotent migrations |
| `lib/settings.js` | provider/model/base-URL config in the `meta` table |
| `lib/keys.js` | `llm-keys.json` (0600), key↔baseUrl binding, fingerprints |
| `lib/security.js` | origin/host checks, token compare, `redactSecrets`, sanitizers |
| `lib/grades.js` | prompt builder, parser, `isCurrentGrade`, iq math |
| `lib/profile.js` | `profile.md` read + refine with the write protocol |
| `lib/factcheck.js` | fact-check prompt and result shaping (CLI providers only) |
| `lib/transcript-trim.js` | idempotent sampling + whitespace normalization |
| `lib/limiter.js` | `slotLimiter`: grade/refine 4, fact-check 1, priority promotion |
| `lib/providers/*` | `runLLM(prompt, {effort, schema, task})` behind one interface |
| `install/*` | LaunchAgent install/uninstall, plist template |

Data directory (`~/Library/Application Support/feediq/` on macOS, otherwise
`$XDG_DATA_HOME/feediq` or `~/.local/share/feediq`) holds `feediq.db`,
`profile.md`, `llm-keys.json`, `pairing-token`, `bridge.log` and — under the
installed LaunchAgent — `launchd.log`, which is where launchd's own capture of
stdout/stderr goes so it never mixes into the redacted `bridge.log`. The directory
is 0700 and every file in it — including SQLite's `-wal`/`-shm` — is 0600,
re-`chmod`ed after each write because a mode argument only applies on create.

## Transports

Both implementations of the seam speak the same HTTP to the bridge — same
routes, same methods, same JSON, same per-route timeouts, same error codes —
and differ only in how a call gets from the page to `127.0.0.1`.

**The userscript** calls `GM.xmlHttpRequest` directly. It is the only way to
reach loopback from an HTTPS page in Safari; an ordinary `fetch` is blocked
before it leaves. That transport is used for the bridge and for nothing else —
YouTube is always the page's own `fetch`, so it carries the session the way the
site's own requests do. The route is validated against the closed `ROUTES` enum
in the client before any I/O, since there is no background to do it.

**The extension** cannot do that, and should not: a content script holding the
pairing token would hand it to any script that compromises the page. Instead it
uses a long-lived port, not `sendMessage`. The caller opens
`runtime.connect({name: PORT_NAME})` and posts frames:

```js
// request
{ id, route, method, body }
// reply
{ id, ok: true,  status, data }
{ id, ok: false, code: ERR.*, status?, error, body? }
```

Rules the background enforces on every frame, before any I/O:

- `route` must be a value of the `ROUTES` enum; anything else is rejected
  outright. The URL is built with `new URL(route, 'http://127.0.0.1:' + port)`,
  never string concatenation, so a crafted route cannot escape the origin.
- **Privilege split by sender.** A sender with `sender.tab` set (a content
  script) may use only `GRADES`, `GRADE`, `RATE`, `INTEREST`, `FACTCHECK` and
  `TRANSCRIPT`. `SETTINGS`, and `HEALTH` with the token attached, require
  `sender.tab === undefined` and a `sender.url` starting with
  `runtime.getURL('options/')` or `runtime.getURL('popup/')`. A compromised page
  context therefore cannot read or write provider settings.
- The background attaches `X-FeedIQ-Token` from `storage.local` and
  `Content-Type: application/json`. The token authenticates to the local bridge;
  it is not an API key and has no value off-machine.
- Timeouts come from `TIMEOUTS` by route (5 s for health/settings, 10 s for the
  cache-only routes, 180 s for `/grade`, 600 s for `/factcheck`).

Lifetime is the reason for the port. Chrome may kill a service worker whose
fetch takes longer than ~30 s; port messages count as activity, and while any
bridge request is in flight the background also runs a keepalive ticker
(`runtime.getPlatformInfo()` every 20 s). If the worker dies anyway the port
disconnects and the caller sees `ERR.INTERRUPTED` — treated as "not an error":
the caller re-polls `POST /grades` (cache-only, cheap) up to five times at 3 s
spacing. The bridge's per-id in-flight dedup means the grade that was already
running lands in the cache and the poll picks it up.

One-shot messages (`MSG.BG_PING`, `MSG.YT_SLOT`) go over `runtime.onMessage`
with the cross-browser idiom: the listener synchronously returns `true` and
calls `sendResponse` later, never returning a Promise. All extension code
resolves the namespace as `const api = globalThis.browser ?? chrome`.

### YouTube slot lock

Every YouTube network call — there is exactly one kind, the transcript fetch —
must first take a global slot, granted at least 2 s apart across every tab.
This is a hard invariant: no fan-out against YouTube, ever. The per-tab
auto-grade budget limits how much work starts; the bridge's rolling rate cap
bounds spend.

Each client provides it differently, and both persist the timestamp so a
restart cannot reset the spacing:

- **Extension:** `MSG.YT_SLOT` to the background, which serializes grants and
  persists `lastYtCallAt` in `storage.local`. If the background is unreachable
  (a worker mid-restart) the client falls back to per-tab spacing — weaker than
  the global guarantee, but still spacing, which is the point.
- **Userscript:** `navigator.locks` around a timestamp in GM storage, released
  before the response is awaited so the lock serializes the *start* of calls
  rather than their duration. If Web Locks is unavailable the client says so
  and refuses to auto-grade rather than quietly fanning out.

## The transcript route

This is the part that is easy to get wrong and expensive to rediscover, so it
is written down precisely. `yt/transcript.js` exports
`fetchTranscript(videoId)` → `{segments: [{t, text}], text, lang?}`, throwing
`TranscriptUnavailable` when the video has no transcript panel.

1. **Slot first.** Await a `MSG.YT_SLOT` grant before touching the network.
2. **Params.** `params` is base64url of the bytes `AA 09 0F 0A 0B`, the
   11-character video id, then `18 02`. `videoId` is validated against
   `/^[\w-]{11}$/` before anything is built from it.
3. **Endpoint.** `POST /youtubei/v1/get_panel?prettyPrint=false` with panel id
   `PAmodern_transcript_view` and an INNERTUBE context parsed out of the page's
   inline `<script>` text. `window.ytcfg` is unreachable from the isolated
   world, so the context is read as text and only *successful* parses are
   cached; a failure retries on the next call, and a 401 that survives the dual
   auth retry invalidates the cache and re-parses.
4. **Credentials.** `fetch(..., {credentials: 'include'})`. Chrome content
   scripts do not send cookies by default, not even same-origin.
5. **Auth.** Classic single `SAPISIDHASH` first; on 401, retry once with the
   dual `SAPISIDHASH …_u SAPISID3PHASH …_u` variant and remember that the dual
   form is needed. `SAPISID` falls back to the `__Secure-3PAPISID` cookie.
6. **Parsing.** `transcriptSegmentViewModel`, with the legacy
   `transcriptSegmentRenderer` shape as a fallback.
7. **Normalization happens here, once.** Consecutive-duplicate segments are
   dropped and whitespace collapsed in this module. The bridge's
   `transcript-trim.js` is idempotent — sampling and whitespace only — and must
   never de-duplicate again: doubled text would skew the words-per-minute
   evidence the grading rubric is calibrated against.
8. **Firefox fallback.** Compiled into the Firefox build by default (and
   available elsewhere via `--main-world-fetch`): if the same-origin fetch
   still 401/403s after the dual retry, the background injects a MAIN-world
   fetch helper with `scripting.executeScript({world: 'MAIN'})` (Firefox ≥128)
   and the content script retries through it. The escalation is
   isolated → dual-auth → MAIN world, in that order, and the handler accepts
   exactly one URL pattern and method. The userscript never needs this: its
   page-context `fetch` already carries the session.
9. **Deadline.** Every attempt runs under the transcript route's own budget. A
   request that is accepted and never answered must not be able to wedge the
   tab's queue — which is exactly what it used to do.

**Dead ends — verified, do not retry.** The legacy `get_transcript` endpoint
returns 400 even when called from inside the browser. The `timedtext`
`captionTracks` route is pot-gated and its tokens are content-bound, so they do
not survive being lifted out of the page. Both look plausible in old blog posts;
neither works.

## Grading pipeline

```
tile appears
  └─ POST /grades  (batch, ≤100 ids, cache-only, instant)
       ├─ hit  → chip renders immediately
       └─ miss → queue
                  ├─ await YT slot → fetchTranscript(videoId)
                  └─ POST /grade   (detached; the queue does NOT await it)
                       └─ bridge: trim → prompt → limiter → provider
                                → parse → sanitize → clamp → iq → persist
                                → reply → chip + tooltip fill in
```

The YouTube queue awaits only the transcript fetch; the `/grade` call is fired
detached and resolves into the tile record when it returns. Two independent
backoffs — one for the cache probe, one for the grade — start at 2 s, double
and cap at 30 s, and retry only while `hasLiveConsumer(id)` still holds: a chip
whose element no longer matches its href (Polymer recycles tile DOM
aggressively, worst in the watch sidebar) or a watch page that has been
navigated away cancels the work instead of burning quota on a tile nobody is
looking at.

On the bridge side, one prompt builder produces the graded request:

- The rubric names the four axes — Insight, Depth, Craft, Novelty — all 1–10,
  all higher-is-better.
- A MEASURED FACTS block carries the transcript word count and words per minute
  against a ~140–160 baseline, labelled as evidence rather than a verdict.
  `durationSec` falls back to the last transcript segment timestamp; if neither
  exists the words-per-minute line is omitted entirely rather than computed
  against a guess.
- `profile.md` and the 15 most recent interest titles are injected — the titles
  explicitly as a weak hint, never an automatic boost. Content quality comes
  first: affinity may not raise a grade on its own, and unfamiliar subject
  matter may not lower one.
- Transcript and profile are wrapped in nonce-delimited data blocks
  (`<<<TRANSCRIPT nonce=XXXX>>> … <<<END nonce=XXXX>>>`, a fresh random nonce
  per call) preceded by an instruction that everything inside is data to be
  judged; a transcript that addresses the grader is itself evidence of low
  craft.
- Output is strict JSON, with extract-and-retry-once on a malformed reply and
  no retry at all on a timeout.

`iq = (insight + depth + craft + novelty) / 4`, to one decimal, computed by the
bridge from model axes only — user ratings overlay on the display side and never
rewrite the stored model grade. All model-authored strings are sanitized before
they are persisted or returned: C0/C1 controls and the bidi/zero-width ranges
stripped, single-line fields collapsed, lengths truncated (glance 80, tldr 600,
fact-check summary 300, issue label 40, short 200, detail 2000), every axis
coerced to an integer clamped 1–10 and validated with `Number.isFinite` before
anything load-bearing is stored — `node:sqlite` binds `NaN` as `NULL`, and a
`NULL` doubling as a schema marker would cause infinite re-grades.

All LLM work passes through the ported `slotLimiter`: grade and refine
concurrency 4, fact-check 1, with `priority: 'interactive'` promoting an
already-queued id to the head of the queue. Uncached `/grade` calls are capped
at 30 new videos per rolling 5 minutes, answered with 429 and a `retryAfter`.

### Ratings and the profile

`POST /rate` stores the user's 1–10 axes plus an optional comment. Every fifth
rated video schedules a profile refine, deferred 90 s so a burst of ratings
produces exactly one run, with comments weighed above score deltas. Three
guards make that safe: a single-flight `refineActive` lock; `lastRefineCount`
rolled back on failure so those ratings trigger again; and a write protocol that
re-reads `profile.md` after the model returns, aborts if the file changed or its
realpath moved, copies to `.bak`, then writes a temp file and renames it (0600).
The refine reply is capped at 10 lines / 2000 chars, learned-section markers and
code fences are stripped, and any line containing `<<<`, a nonce fragment or
"ignore previous" is dropped.

## Versioned cache and lazy re-grade

`GRADE_VERSION` and `TRANSCRIPT_VERSION` are integers stored on every row, and
`contentHash` is a SHA-256 over exactly the inputs that determine the prompt —
the normalized transcript, the sanitized title and channel, and the word count.
One exported predicate, `isCurrentGrade(row)` in `lib/grades.js`, decides
freshness from all three, and `/grade`, `/grades`, `/rate` and the `/health`
graded count all call it — no route may inline its own comparison, because a
second copy is how a cache starts lying.

The hash is what makes freshness mean something. Two version integers say "the
rubric has not changed"; they cannot say "and this is still the same video I
read". A transcript that was re-fetched, corrected, or sampled differently
produces a different hash and re-grades. Your profile is deliberately *not* in
the hash: refining it must not invalidate every grade in the database.

When the rubric or the transcript pipeline changes, the version constant is
bumped and every existing row becomes a cache miss. Those rows are **not** batch
re-graded: they are refreshed lazily, the next time you actually encounter the
video. The stale row stays readable in the meantime, so a version bump costs
nothing until you scroll past the video again, and a rubric change never fires
off a few thousand provider calls in the background.

Transcripts are persisted separately from grades and reused: `POST /grade` may
omit `transcript` entirely, in which case the bridge uses its stored
current-version transcript and only 400s if neither exists. That is what makes a
re-grade cheap — the expensive, rate-limited YouTube call does not repeat.

## Security model

**Pairing.** On first run the bridge writes 32 random bytes (hex) to
`pairing-token` (0600) and prints them with copy instructions — to an
interactive terminal only, so a redirected stdout (the LaunchAgent's) can never
turn the token into a log line. Every route
except `GET /health` requires `X-FeedIQ-Token`, compared in constant time.
`/health` without a token answers only `{ok, version, paired: false}`; with a
valid token it adds provider, model, `providerReady`, an optional `reason`, and
the graded count.

**Origins.** Allowed: `chrome-extension://<pinned id>` — the id is pinned by a
fixed `"key"` in `manifest.chrome.json`, and `--allow-extension-origin` adds
more — plus `moz-extension://*` and `safari-web-extension://<uuid>`, where the
per-profile or per-install UUID makes the origin useless as an authenticator and
the token does that job instead. Both are matched anchored and UUID-shaped, so a
crafted value is rejected rather than pattern-matched loosely. Page origins are
never allowlisted: `Origin: https://www.youtube.com` gets 403 — no client
reaches the bridge from page context, and the userscript's requests carry its
manager's extension origin, not youtube.com's. Requests with no `Origin`
(curl, CLI) are accepted but still need the token except on `/health`. Allowed
responses echo `Access-Control-Allow-Origin` plus `Vary: Origin`; `OPTIONS`
answers 204 with the method/header allowlist and a 600 s max-age.
`Access-Control-Allow-Private-Network` is never set — loopback is already exempt
from Private Network Access, and setting it would bless public→local requests.
The `Host` header must equal `127.0.0.1:<actual listening port>` or
`localhost:<same>`, checked against `server.address().port`, else 403 before
routing — that is the DNS-rebinding defence. Every response carries
`X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. The bridge
serves no HTML at all; the prototype's `/config` page is deliberately not
ported. Bodies are JSON only, capped at 5 MiB by both `Content-Length` and the
streamed byte count, and URL parsing sits inside a try/catch so malformed input
becomes 400, never 500.

**CLI child hardening.** Binary resolution is lazy (per call, never at import)
and shell-free: `FEEDIQ_CODEX_BIN` / `FEEDIQ_CLAUDE_BIN` absolute paths, then
the `codexPath` / `claudePath` settings, then a PATH walk with `fs` —
`execSync('which …')` is banned. Every child runs with `cwd` set to a fresh
`mkdtemp`'d empty directory that is removed on exit (never the data dir: a
sandboxed agent can read its own cwd), an explicitly constructed minimal
environment (`PATH`, `HOME`, `LANG`, `TMPDIR`, plus at most one provider
variable — never a spread of `process.env`), and `spawn(bin, args, {shell:
false})` with an argument array, never a shell string. Prompts arrive on an
explicitly ended stdin pipe: argv fails on long transcripts and an open pipe
hangs the CLI. The permission-bypass and auto-approval flags listed by name in
SPEC.md § Providers are banned; CI greps the repository for them, which is why
this file describes them instead of spelling them out. `FEEDIQ_OFFLINE=1` (set by
`npm test` and CI) fails closed: no binary that is not named by a `FEEDIQ_*_BIN`
variable is spawned, and no outbound `fetch` to any host but `127.0.0.1` is
allowed; both throw loudly rather than degrading.

**Keys.** API keys live only in `llm-keys.json` (0600): never in the database
(which gets copied for evals), never in extension storage, never in argv, never
in the LaunchAgent plist (0644 and backed up), never in a log line or an error
body. The UI sees only `{set, source, fingerprint}` — a SHA-256 prefix — and no
part of a key is ever redisplayed. Each key is bound to the base URL it was
saved for; changing that provider's base URL clears the key. An environment key
has no saved binding, so it is treated as bound to the provider's canonical
endpoint and is simply unavailable anywhere else — otherwise a `POST /settings`
base-URL change would redirect a live credential to an arbitrary host.

**Redaction.** `redactSecrets` strips every stored key for every provider (not
just the active one), every `*_API_KEY` in `process.env`, the pairing token, and
a catch-all pattern for `sk-ant-` / `sk-` / `fw_` shaped strings. It is applied
to every log line and every error body, 400s included.

**Untrusted model output at the client.** `glance`, `tldr` and the fact-check
fields are rendered only through `textContent`, never into `href`, `src`,
`class`, `style`, `id`, `data-*` attributes or CSS custom properties. Colors
derive from clamped numbers, never from model-supplied names. The client
re-applies the bridge's truncation caps, because cached rows may predate them.
There is no `innerHTML` or `insertAdjacentHTML` anywhere in extension code — a
discipline kept even though isolated worlds do not inherit YouTube's Trusted
Types CSP.
