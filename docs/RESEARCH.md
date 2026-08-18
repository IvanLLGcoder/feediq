# Platform research — verified facts (2026-08)

Facts gathered before the build; SPEC.md is authoritative where they overlap.
Confidence noted where it matters. Sources: MDN, developer.chrome.com,
Mozilla bugzilla, local CLI probes.

## Chrome (MV3)

- Content-script `fetch()` does NOT send cookies by default, even
  same-origin. Use `credentials: 'include'` for the YouTube InnerTube calls.
- Host-permission match patterns ignore the port: `http://127.0.0.1/*`
  covers every port.
- Loopback (127.0.0.0/8) is exempt from mixed-content blocking and from
  Private Network Access permission prompts. The SW can fetch
  `http://127.0.0.1:<port>` with only the host permission.
- Service worker lifetime: ~30 s idle timeout; a fetch whose response takes
  >30 s can be killed. Extension API calls reset the timer → keepalive
  ticker (`runtime.getPlatformInfo()` every ~20 s) while bridge requests are
  in flight; hard cap ~5 min per request. Port messages count as activity;
  an idle open port does not.
- Isolated-world content scripts do NOT inherit the page's Trusted Types
  CSP (YouTube enforces TT since 2024). MAIN-world injected code DOES.
- No Chrome Web Store policy blocks a localhost HTTP helper; document it
  clearly in the listing/README.

## Firefox (MV3)

- `host_permissions` and `content_scripts` origins are OPTIONAL by default;
  Firefox 127+ shows them in the install prompt but the user can decline.
  Options page must check `permissions.contains` and offer a
  `permissions.request` button (must run in a user-action handler).
- `optional_host_permissions` exists from Firefox 128.
- No `background.service_worker` support: use `background.scripts` (event
  page). Since Firefox 121 the background starts fine even when a
  `service_worker` key is also present (dual-key manifests are safe, but we
  ship separate per-target manifests anyway).
- Content-script `fetch()` to the page's own origin sends cookies (default
  `same-origin` credentials). Total Cookie Protection only partitions
  third-party contexts — first-party YouTube tabs are unaffected (likely,
  not hammer-verified → live test on install).
- Firefox content-script fetches OMIT the Origin/Referer headers by design.
  If YouTube's SAPISIDHASH check ever 401s on that, the dual-hash retry +
  MAIN-world fallback (scripting.executeScript world:'MAIN', Firefox ≥128)
  covers it.
- Loopback fetch from the background is fine (Firefox 84+ treats loopback
  as secure).
- New AMO submissions (since 2025-11) require
  `browser_specific_settings.gecko.data_collection_permissions`.
- `strict_min_version: "128.0"` (needs optional_host_permissions +
  world:'MAIN'; CSS `:has()` OK since 121).

## Claude Code CLI (probed locally, v2.1.234)

- Headless: `claude -p --output-format json --model <model>`; prompt via
  piped, ended stdin OR argv. Wall time ~4 s minimal.
- JSON envelope: answer in `result` (string); also `is_error`, `num_turns`,
  `total_cost_usd`, `usage`, `modelUsage`. Parse `result`, check `is_error`.
- Tool restriction: `--allowedTools "WebSearch"` (quote the list); empty
  allowlist for no tools.

## Codex CLI

- `codex exec` floor ~12 s regardless of config; persistent `codex
  mcp-server` child is the fast path (~warm calls, parallel). Effort low ≈
  high for short-text judgment; grading uses medium (full-transcript).
- Prompts must go through an explicitly ended stdin pipe (argv fails on long
  transcripts; an open pipe hangs codex).

## Node

- `node:sqlite` is unflagged only from Node 23.4/24; engines and CI pin
  Node ≥24 (local dev machine runs 26.x).
