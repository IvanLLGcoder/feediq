# Releasing

One version number, single-sourced from `package.json`. The test suite asserts
that the Chrome manifest, the Firefox manifest, the userscript metadata block
and the top `CHANGELOG.md` heading all agree with it; the release workflow adds
the one check tests cannot make — that the git tag agrees too.

## Steps

1. **Land everything.** `main` is green and the working tree is clean.
2. **Write the changelog.** Move entries out of `## Unreleased` into a new
   `## 0.2.0 — 2026-08-21` heading. Call out explicitly, in this order, anything
   that: adds a browser permission or host pattern, changes what leaves the
   machine, changes the bridge HTTP API, requires a database migration, or fixes
   a security issue. People skim release notes for exactly those five things.
3. **Bump the version.** `npm version 0.2.0 --no-git-tag-version`, then run
   `npm test` — the version-agreement test tells you every other file that still
   disagrees.
4. **Rebuild the committed userscript.** `dist/userscript/` is tracked on
   purpose: `@downloadURL` and `@updateURL` point at raw paths on `main`, so the
   file people install and the file update checks read are the ones in the
   repository. Run `node tools/build.mjs --target=userscript` and commit both
   `feediq.user.js` and `feediq.meta.js` with the version bump — a release whose
   metadata says 0.2.0 while the raw file still says 0.1.0 silently breaks every
   installed copy's update check.
5. **Commit and tag.**
   ```sh
   git commit -am "Release 0.2.0"
   git tag v0.2.0
   git push && git push --tags
   ```
6. **Review the draft.** The `release` workflow builds from a clean checkout,
   attaches the two extension zips, `feediq.user.js`, `feediq.meta.js` and
   `SHA256SUMS.txt`, attaches build provenance, and opens a **draft** release.
   Read the generated notes, paste the changelog section at the top, publish.

## What must never change silently

`@namespace` and the Firefox `browser_specific_settings.gecko.id` identify the
script and the add-on to their managers. Changing either turns an update into a
second, separate install for everyone who already has it.

`@downloadURL` and `@updateURL` point at stable paths on `main`, never at a
version-specific release asset — a userscript manager that is told to check a
frozen URL will never see another update. Release assets exist for pinning and
for auditing a specific version, not for the update channel.

## Reproducing an artifact

Builds are unminified and deterministic given the same checkout and the same
Node major version. Use **Node 24** — the version `release.yml` pins — or the
archives will hash differently even though their contents are identical: a zip
stores deflate-compressed data, and zlib's output varies between Node majors.

```sh
git checkout v0.2.0
npm ci
node tools/build.mjs --target=all
shasum -a 256 dist/*.zip dist/userscript/feediq.user.js   # sha256sum on Linux
```

Do **not** run `tools/gen-icons.mjs` first. The icons are committed artifacts and
a PNG's pixel data is deflate-compressed, so regenerating them under a different
zlib produces different bytes and the archive hash will not match. The release
job packages the tree exactly as tagged, for the same reason.

The hashes must match `SHA256SUMS.txt` on the release. Firefox add-on review
requires exactly this property, and it is the only reason to trust a downloaded
zip over the source you can read.

If you are on a different Node major and only want to check that the archive
holds what the tag says, compare the extracted trees instead — that is
version-independent:

```sh
unzip -q feediq-chrome-0.2.0.zip -d /tmp/released
node tools/build.mjs --target=chrome --no-zip
diff -r /tmp/released dist/chrome && echo identical
```
