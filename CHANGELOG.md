# Changelog

All notable changes to this project are documented here. This project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html); it is pre-1.0, so
minor versions may still change behaviour.

Entries call out, in this order, anything that adds a **permission**, changes
what **leaves your machine**, changes the **bridge API**, requires a
**migration**, or fixes a **security** issue.

## Unreleased

## 0.2.2 — 2026-08-25

### Fixed

- **Safari userscript:** chips, tooltips, popovers and the settings modal
  rendered transparent and borderless. The Userscripts app applies
  `GM.addStyle` as a *user* stylesheet, which YouTube's global element reset
  overrides at author origin. The userscript now injects its CSS as a real
  `<style>` element (author origin, like the extension builds) and falls back
  to `GM.addStyle` only when the page refuses the element.

## 0.2.1 — 2026-08-24

### Changed

- **Safari userscript:** the settings gear now appears on the home and
  `/feed/*` pages only. On a watch page — and so in full-screen playback — it
  no longer sits over the player. Settings stay reachable from a chip's error
  action and the bridge-offline notice.

## 0.2.0 — 2026-08-21

### Added

- **Safari userscript client.** FeedIQ now ships three clients against one
  backend: Chrome MV3, Firefox MV3, and a Safari userscript. Only the transport
  differs — the bridge is never told which client it is talking to. The
  userscript brings its own settings surface (a gear on the page opening an
  accessible modal) sharing the exact controller the options page uses.
- **`node tools/build.mjs --target=userscript`**, emitting `feediq.user.js` and
  a matching `feediq.meta.js` for update checks. `--target=all` builds all three.
- **Grade confidence.** The model reports how well the sampled transcript
  supported its judgement. It never enters the IQ or any axis; it exists so a
  video is not marked below your bar on a judgement the model could not support.
- Fact-check results already in the cache now appear as soon as the watch panel
  opens, instead of only after clicking.

### Changed

- **Bridge API:** grades carry `contentHash` and `confidence`; ratings are
  recorded append-only in `ratingHistory` alongside the existing per-video view.
- **Migration:** additive and idempotent — `grades.contentHash`,
  `grades.confidence`, three identity columns on `feedback`, the new
  `ratingHistory` table, and `factchecks.factcheckVersion`. Existing ratings are
  preserved and back-filled into the history.
- A grade is now considered current only when it matches a hash of the content
  it was computed from, so a re-fetched or corrected transcript re-grades instead
  of silently serving a stale judgement. Refining your profile does not
  invalidate grades.
- Fact-check results are versioned, so a prompt change no longer serves stale
  answers forever.
- Transcript word counts are measured before sampling, so the prompt no longer
  tells the model that a six-hour video speaks at 67 words a minute.
- One absolute deadline per request, drawn down by each provider attempt, with
  headroom reserved for parsing and persistence.

### Fixed

- **Security-adjacent:** provider API keys are written atomically with a backup;
  a crash mid-write could previously truncate the key file, which was then read
  back as "no keys". Settings updates are transactional, so a failed key write
  can no longer delete a credential while reporting failure.
- Migrations run in a transaction and inspect the schema instead of catching
  every error, so a real failure can no longer advance the schema version.
- A strict-JSON retry no longer re-sends a request after a 401, a 429, a missing
  CLI binary or an unknown model.
- The installer verifies the service is actually listening before reporting
  success; the uninstaller aborts instead of deleting files when `launchctl`
  refuses to unload the job.

### Permissions

**Chrome now asks for one permission fewer.** `scripting` moved to the Firefox
build, which is the only one that can use it — the Chrome build compiles that
code path out entirely. No new permission, no new host pattern, and nothing new
leaves your machine. The Safari userscript grants `GM.xmlHttpRequest` (the only way to reach
loopback from an HTTPS page), `GM.getValue`/`GM.setValue` and `GM.addStyle`.

## 0.1.0

First working version: MV3 extension for Chrome and Firefox, local Node bridge,
four grading axes (Insight, Depth, Craft, Novelty) composited into one IQ score,
hover tooltips, a watch-page panel with ratings and on-demand fact-checks, Watch
Later interest capture, and a choice of provider — Codex CLI, Claude Code CLI,
the Anthropic API, Fireworks, or any OpenAI-compatible endpoint.
