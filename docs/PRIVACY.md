# Privacy

FeedIQ stores everything locally — grades, transcripts, profile and keys never
leave your machine except through the provider you choose. What leaves depends
on that choice: CLI providers (Codex, Claude Code) send transcripts through your
existing subscription; Anthropic / Fireworks / custom endpoints send the
transcript, your learned profile and recent interest titles to that API;
fact-check additionally issues live web searches derived from the transcript;
the Discuss button copies the transcript to your clipboard and opens claude.ai.

That paragraph is the honest version, and the rest of this file is the detail
behind it. FeedIQ has no server of its own, no telemetry, no analytics and no
update channel that reports anything back.

## What is stored, and where

Everything lives in one 0700 directory —
`~/Library/Application Support/feediq/` on macOS, otherwise
`$XDG_DATA_HOME/feediq` or `~/.local/share/feediq` — with every file inside it
0600:

| File | Contents |
|---|---|
| `feediq.db` | grades, normalized transcripts, your ratings and comments, interest titles, fact-check results |
| `profile.md` | the learned description of your bar, refined from your ratings |
| `llm-keys.json` | API keys, one per provider, each bound to its base URL |
| `pairing-token` | the local authenticator the extension sends to the bridge |
| `bridge.log` | video ids, durations, timings, errors (redacted, never key material) |
| `launchd.log` | whatever the LaunchAgent's process wrote to stdout/stderr |

The client stores preferences and the pairing token, and nothing else: the
extension in its own `storage.local`, the userscript under two `GM` keys with
the token kept separate from everything else. **API keys never touch client
storage**, and they are never written to the database (it gets copied for
evals), to argv, to the LaunchAgent plist (0644 and swept into backups), or to
any log line or error body. The key file is written atomically with a backup, so
a crash cannot leave it truncated.

## What leaves your machine, per provider

The transcript is always the bulk of what is sent. "Profile" means the contents
of `profile.md`; "interest titles" means up to the 15 most recent titles of
videos you added to Watch Later, injected as a weak hint.

| Provider | Where it goes | Transcript | Title / channel | Profile | Interest titles | Web searches |
|---|---|---|---|---|---|---|
| **Codex CLI** | OpenAI, via your Codex subscription | yes | yes | yes | yes | fact-check only |
| **Claude Code CLI** | Anthropic, via your Claude subscription | yes | yes | yes | yes | fact-check only |
| **Anthropic API** | `api.anthropic.com`, with your key | yes | yes | yes | yes | never |
| **Fireworks** | `api.fireworks.ai`, with your key | yes | yes | yes | yes | never |
| **OpenAI-compatible** | the base URL you configured, with your key | yes | yes | yes | yes | never |
| **Discuss with Claude** | your clipboard, then `claude.ai` in a new tab | yes | yes | no | no | no |

Notes on the table:

- **Fact-check** is available on CLI providers only. It runs the transcript
  through a web-search-enabled call, so claims derived from the transcript are
  issued as live search queries to that provider's search backend. The
  fact-check prompt deliberately excludes `profile.md` and your interest
  titles — a fact-check is about the video, not about you.
- **Discuss with Claude** copies a title/channel/URL header plus the transcript
  (truncated at 200 000 characters with a marker) to your clipboard and opens
  `claude.ai/new`. It never copies your profile, grades or ratings, it only runs
  on an explicit click, and the toast always states exactly what was copied.
  Nothing is sent automatically — you paste it, or you do not.
- **Ratings and comments** are sent to your provider indirectly: every fifth
  rated video triggers a profile refine, and the refine prompt contains your
  numeric ratings and your **comment text**, along with video titles and their
  tldrs truncated to 150 characters. If you write something in a rating comment
  that you would not send to your provider, do not write it there. The refined
  profile is then injected into every later grading call (fact-check excepted).
- **YouTube** sees one extra request per graded video: the transcript panel
  fetch, made from your own logged-in session, globally serialized to at least
  one call every 2 seconds. FeedIQ never reads your Watch Later playlist; it
  only observes the click that adds to it.
- **No page origin ever talks to the bridge.** Content scripts have no bridge
  access; requests carrying `Origin: https://www.youtube.com` are rejected 403.

## The log file

`bridge.log` records video ids, durations, timings and errors. It does **not**
record video titles by default, because a list of titles is a browsing history.
Set `FEEDIQ_LOG_TITLES=1` if you want titles in the log for debugging, and know
what you are turning on.

Every log line and every error body — 400s included — passes through
`redactSecrets`, which strips every stored key for every configured provider,
every `*_API_KEY` in the environment, the pairing token, and anything matching
the `sk-ant-` / `sk-` / `fw_` key shapes.

The pairing token itself is printed only to an interactive terminal, and only
on the run that mints it. Under the installed LaunchAgent — where stdout is a
file — it is never printed at all: launchd's own capture goes to a separate
`launchd.log`, the agent runs with `FEEDIQ_LOG_CONSOLE=0`, and the token is read
from `pairing-token` (0600). No log file you might attach to a bug report has
ever held it.

## Deleting things

- One video's grade: re-grade it, or delete the row from `feediq.db`.
- The learned profile: delete `profile.md` (a `.bak` copy is kept beside it by
  the refine write protocol — delete that too).
- A stored key: clear it from the options page, or delete `llm-keys.json`.
- Everything: stop the bridge and remove the data directory.
  `node bridge/install/uninstall.mjs --purge` does both on macOS.

Nothing is retained anywhere else, because there is nowhere else. What your
provider retains is between you and that provider's own policy.
