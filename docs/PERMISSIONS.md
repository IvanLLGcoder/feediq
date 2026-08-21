# Permissions

Every permission FeedIQ asks for, the one feature that needs it, and what would
break without it. If you find an entry here that no longer maps to real code,
that is a bug worth reporting.

## Browser extension (Chrome and Firefox)

| Permission | Why it exists | What it can reach |
|---|---|---|
| `storage` | Your settings: bridge port, pairing token, score thresholds, auto-grade count, and the toggles for Shorts hiding, the watch panel and fact-checks. Also the timestamp of the last YouTube call, which is how the ≥2 s spacing survives a service-worker restart. | The extension's own local storage. Never synced, never sent anywhere. Provider API keys are *not* stored here — see below. |
| `clipboardWrite` | "Discuss with Claude" puts the video's title, channel and transcript on your clipboard so you can paste it into a new chat. | Only when you click that button. |
| `scripting` — **Firefox only** | Firefox's path for the YouTube transcript request. Its isolated content world does not reliably carry the credentials YouTube's own endpoint requires, so after the ordinary attempt is refused the request is re-run in the page's world. The background injects one helper, at one hard-coded URL pattern and method, and nothing else. Chrome has never needed this, so the Chrome build does not ask for the permission and does not contain the code. | `www.youtube.com` only. |
| `host_permissions: *://www.youtube.com/*` | Reading the video tiles on the page and fetching transcripts from YouTube's own internal endpoint, the same one the site calls when you open the transcript panel. | `www.youtube.com`. |
| `host_permissions: http://127.0.0.1/*` (Chrome) / `optional_host_permissions` (Firefox) | Talking to the bridge on your machine. On Firefox this is optional and requested from the options page, so declining it leaves the rest of the extension intact. | Loopback only. The bridge does not listen on any other interface. |

FeedIQ requests no `tabs`, no `<all_urls>`, no `webRequest`, no `cookies`
permission, and loads no remote code — every line that runs is in the package
you installed.

## Safari userscript

A userscript declares capabilities instead of permissions. FeedIQ's metadata
block grants exactly four:

| Grant | Why it exists |
|---|---|
| `GM.xmlHttpRequest` | The *only* way a page-context script can reach `http://127.0.0.1` from an HTTPS page in Safari. It is used for the bridge and for nothing else — YouTube requests go through the ordinary page `fetch`, so they carry your session the same way the site's own requests do. |
| `GM.getValue` / `GM.setValue` | The same settings the extension keeps in `storage`, plus the pairing token, kept under its own key so it is never mixed into a settings export. |
| `GM.addStyle` | Injecting FeedIQ's stylesheet. Every rule is scoped to a `fiq-` class or a `data-fiq-` attribute. |

`@match` is `https://www.youtube.com/*` and nothing else. `@noframes` keeps it
out of embedded players.

## What the bridge can reach

The bridge is a local Node process, not a browser component, so browser
permissions do not constrain it. What does:

- It binds `127.0.0.1` and refuses any request whose `Host` header is not the
  address it is listening on.
- Every route except `GET /health` requires your pairing token.
- It talks to exactly one external service: the model provider you configured.
  Nothing else leaves the machine. See [PRIVACY.md](PRIVACY.md).
- Provider API keys live in `llm-keys.json` beside the database, mode 0600 in a
  0700 directory — never in browser storage, never in the database, never in a
  log line.
