# Contributing

Thanks for looking. This is a small, opinionated project: it grades what is in
front of you and it runs entirely on your machine. Changes that hold those two
lines are welcome.

## Setup

You need **Node ≥ 24** — the bridge uses the built-in `node:sqlite` and has no
npm runtime dependencies at all. The only dev dependency is esbuild.

```sh
git clone https://github.com/IvanLLGcoder/feediq
cd feediq
npm ci
npm test            # hermetic: no network, no provider process
```

Run a bridge against a throwaway database in the repo instead of your real one:

```sh
npm run bridge      # 127.0.0.1:8490, data in ./data (gitignored)
```

It prints the pairing token at first start. Paste that into whichever client you
are testing.

## Building the clients

```sh
node tools/build.mjs --target=all         # chrome + firefox + userscript
node tools/build.mjs --target=chrome
node tools/build.mjs --target=firefox
node tools/build.mjs --target=userscript
node tools/build.mjs --target=all --dev   # sourcemaps, no zips
```

Output is deliberately **unminified**. Firefox review and any human auditor need
to read what they are running, and the bundles are small enough that it costs
nothing.

- **Chrome** — `chrome://extensions`, enable Developer mode, *Load unpacked*,
  choose `dist/chrome`.
- **Firefox** — `about:debugging#/runtime/this-firefox`, *Load Temporary
  Add-on*, choose `dist/firefox/manifest.json`.
- **Safari** — install a userscript manager, then load
  `dist/userscript/feediq.user.js`. Reload any open YouTube tab: a userscript
  only attaches on a fresh page load.

## Tests

```sh
npm test                                      # everything
node --test test/bridge.unit.test.mjs         # one file
node tools/build.mjs --target=all
npm run e2e                                   # opt-in, headless real-browser checks
```

The suite is hermetic by construction: `FEEDIQ_OFFLINE=1` makes any outbound
request or provider spawn a failure rather than a slow test, and the CLI
providers are replaced by fixtures under `test/fixtures/`. If a test of yours
needs the network, it is not a test — it is a manual check, and it belongs in a
comment on the PR instead.

The end-to-end harness is separate from `npm test`. It starts a real bridge on
an ephemeral port with temporary data, serves local YouTube-shaped fixtures,
and runs the built userscript and Chrome extension in headless Chromium. It
uses `playwright-core` only when available; otherwise it prints one skip line
and exits successfully. Install it without changing this package, then install
its Chromium build:

```sh
npm install --no-save --package-lock=false playwright-core
npx playwright-core install chromium
```

Alternatively, point `NODE_PATH` at a directory that already contains
`playwright-core` and a cached Chromium build.

`test/repo.hygiene.test.mjs` enforces the structural rules (no `innerHTML` in
client code, no absolute personal paths, the port pinned in every file that
hard-codes it, one version everywhere). It is the fastest way to discover you
have violated an invariant.

## The rules that are not negotiable

These are enforced by tests and by CI, and a PR that trips one will be asked to
change rather than to justify:

1. **YouTube calls are globally serialized, at least 2 s apart.** Never fan out
   against YouTube, in any client.
2. **No `innerHTML` or `insertAdjacentHTML` in client code.** YouTube enforces
   Trusted Types, and model output is untrusted text. Build DOM nodes.
3. **The bridge has zero npm runtime dependencies**, and migrations are additive
   and idempotent — nothing drops or rewrites user data.
4. **Extension content scripts never fetch the bridge.** They go through the
   background port with a closed route enum. The userscript, which has no
   background context, uses `GM.xmlHttpRequest` from one dedicated module and
   enforces the same closed enum itself.
5. **API keys live only in `llm-keys.json`** (0600), never in the database,
   browser storage, logs, error bodies, the launchd plist or argv.
6. **The bridge never learns which client it is talking to.** No client-type
   header, no per-client branching. That is what keeps three clients honest
   against one backend.

## Style

Plain modern ESM JavaScript. No TypeScript, no frameworks, no build-time magic
beyond bundling. Small modules, JSDoc on exports, `node:` prefixes on core
imports. Comments explain a constraint — why the code must be this way — not
what the next line does.

UI copy is short, neutral and lowercase-shy: it says what happened and what to do
about it.

## Pull requests

Say what changed and why, list the commands you ran, and check the boxes in the
template honestly — especially the ones about permissions, what leaves the
machine, and API changes. Screenshots for anything visible.

If you are about to make a large change, open an issue first. It is a small
project and a short conversation can save a long branch.
