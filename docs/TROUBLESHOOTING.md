# Troubleshooting

Two commands answer most questions. Run them before anything else:

```sh
curl -s http://127.0.0.1:8490/health
curl -s -H "X-FeedIQ-Token: <your token>" http://127.0.0.1:8490/health
```

The first tells you whether the bridge is alive. The second tells you whether
the client is paired and which provider is ready.

---

## Nothing appears on YouTube at all

**No chips, no gear, nothing.** In order of likelihood:

1. **The bridge is not running.** `curl` above answers nothing. Start it with
   `npm run bridge`, or install it as a background service with
   `npm run bridge:install`.
2. **The client is not paired.** The bridge answers but every other route
   returns 401. Copy the pairing token printed at first start (it is also in
   `pairing-token` in the data directory) into the settings surface.
3. **Firefox only — the YouTube host permission was declined at install.**
   Without it the content script is never injected, so the page stays untouched.
   Open the options page; it offers to request the permission again.
4. **Safari only — the userscript is not enabled for youtube.com.** Open the
   Userscripts extension, confirm FeedIQ is listed and enabled, then reload the
   tab. A userscript is only injected on a fresh page load.

## "Bridge not paired" on every chip

The token in the client and the token on disk disagree. The bridge prints the
correct one at startup and stores it in `pairing-token` in the data directory.
Re-installing the bridge does not rotate it; deleting that file does.

## Port already in use

Something else holds 8490. Either free it, or move the bridge:

```sh
npm run bridge -- --port 8491
```

and set the same port in the client's settings. The two must match — the client
has no way to discover a moved bridge.

## Requests fail with 403 and the bridge log says "origin forbidden"

The bridge only accepts requests from an extension origin or a userscript
manager, never from a page. If you see this with an ordinary install, the client
is reaching the bridge through something unexpected — please report it with the
`Origin` value from the log line.

## Chips spin forever, or a video never gets graded

- **A CLI provider is not signed in.** This is the common one, and `/health`
  will *not* catch it: readiness only checks that the binary exists, not that
  it has a session. Run the provider's own CLI once by hand — if it asks you to
  log in, that was the problem. The failure shows up as a grade that errors
  rather than one that never starts.
- **The model is slow.** A grade has a long timeout on purpose: a full
  transcript through a large model can take minutes. The chip shows the wait
  rather than failing early.
- **The transcript is missing.** Not every video has one. FeedIQ marks those as
  ungradeable instead of retrying forever; there is nothing to fix.

## "Transcript unavailable" on videos that clearly have transcripts

FeedIQ asks YouTube for the transcript the same way the site does, using your
own logged-in session. If that starts failing across the board, YouTube changed
the endpoint — that is a bug worth reporting, with the status code from the
browser console.

On Firefox specifically, the request is retried in the page's world when the
isolated-world attempt is rejected. If both fail, report it: the two failure
modes need different fixes.

## Grades look wrong for you specifically

They are supposed to. Rate videos on the watch panel — the four axes, plus a
comment when the number does not capture it. Every fifth rating rewrites the
local profile that later grading prompts read. A fresh install has no profile
and grades like a stranger; after twenty honest ratings it grades much more like
you.

If a grade is wrong in a way ratings cannot fix — a whole category
systematically misjudged — that is a rubric bug, and the transcript plus your
own scores make an excellent issue.

## Where the logs are

The data directory holds `bridge.log` (redacted, safe to paste after a read) and,
when installed as a service, `launchd.log` (raw stdout/stderr — read it before
pasting). `npm run bridge` prints the exact path at startup.
