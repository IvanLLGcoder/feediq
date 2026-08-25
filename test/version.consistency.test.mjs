import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { userscriptMetadata } from '../tools/build.mjs';
import { VERSION as BRIDGE_VERSION } from '../bridge/server.js';

const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));

test('package version matches the base manifest, userscript metadata and latest release heading', async () => {
  const pkg = readJson(new URL('../package.json', import.meta.url));
  const manifest = readJson(new URL('../extension/manifest.base.json', import.meta.url));
  const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8');
  const heading = [...changelog.matchAll(/^## (?!Unreleased\b)(\d+\.\d+\.\d+)(?:\s+\u2014\s+\d{4}-\d{2}-\d{2})?\s*$/gm)][0]?.[1];
  const metadata = userscriptMetadata(pkg);
  const metadataVersion = metadata.match(/^\/\/ @version (\S+)$/m)?.[1];
  assert.equal(pkg.version, '0.2.2');
  assert.equal(manifest.version, pkg.version);
  assert.equal(metadataVersion, pkg.version);
  assert.equal(heading, pkg.version);
  // The bridge cannot read package.json — it is copied into the data directory
  // without one — so its constant is pinned here instead. A /health that
  // reports a different version than the client is how a bug report starts
  // with two wrong facts.
  assert.equal(BRIDGE_VERSION, pkg.version);
});
