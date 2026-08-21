# Security policy

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: go to the **Security** tab of this
repository and choose **Report a vulnerability**. That channel is private to the
maintainer until a fix is published.

Please do not open a public issue for a security problem, and please do not
include a real API key in your report — a fingerprint or a redacted sample is
enough.

Expect an acknowledgement within a week. If a report is confirmed, the fix and
an advisory are published together, and the reporter is credited unless they ask
otherwise.

## Supported versions

The latest tagged release is supported. FeedIQ is pre-1.0: fixes land on `main`
and go out in the next release rather than as backports.

## Threat model

FeedIQ has three moving parts, and the interesting boundaries are between them.

**The bridge is a local service holding real credentials.** It binds
`127.0.0.1` only, never `0.0.0.0`. Every route except `GET /health` requires the
pairing token in `X-FeedIQ-Token`, compared in constant time. The `Host` header
must equal the address it is actually listening on, checked before routing, so a
DNS-rebinding attempt from a web page fails before it reaches any handler. Only
extension origins are allowed by CORS — a page origin such as
`https://www.youtube.com` is rejected with 403, because no page is ever supposed
to talk to the bridge directly.

**Provider credentials never enter the browser.** API keys live only in
`llm-keys.json` beside the database, mode 0600 in a 0700 directory. They are
never written to the database, to browser or userscript storage, to the launchd
plist, to argv, or to a log line; the settings API returns a fingerprint, never a
key. Everything user-visible passes a redactor that also strips key-shaped
strings the bridge never stored.

**Model output is untrusted data.** A grade, a summary or a fact-check is text a
model wrote about a video whose transcript an unknown person authored. It is
stripped of control and bidi characters, clamped and truncated at the bridge,
and rendered with `textContent` only — there is no `innerHTML` anywhere in the
client, which also keeps FeedIQ compatible with YouTube's Trusted Types policy.
Transcripts and the profile are fenced with a nonce inside prompts so a video
cannot impersonate an instruction.

**CLI providers are children, not shells.** They run with `shell: false`, ended
stdin, an empty temporary working directory, a minimal environment, a read-only
sandbox and no permission-bypass flags.

## Out of scope

- An attacker who already has your user account on your machine: they can read
  `llm-keys.json` and the pairing token directly, and no design here prevents
  that.
- Malicious or compromised browser extensions running in the same profile.
- The privacy practices of the model provider you configure. What FeedIQ sends
  there is documented in [docs/PRIVACY.md](docs/PRIVACY.md); what they do with
  it is their policy, not ours.
