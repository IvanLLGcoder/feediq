import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildUserscript, parseArgs } from '../tools/build.mjs';

test('build target selection includes the userscript without changing extension target helpers', () => {
  assert.deepEqual(parseArgs(['--target=all']).targets, ['chrome', 'firefox']);
  assert.equal(parseArgs(['--target=all']).userscript, true);
  assert.deepEqual(parseArgs(['--target=userscript']).targets, []);
  assert.equal(parseArgs(['--target=userscript']).userscript, true);
});

test('built userscript has one byte-zero metadata block and a self-contained IIFE', async () => {
  const { userPath, metaPath } = await buildUserscript({ dev: false });
  const source = readFileSync(userPath, 'utf8');
  const metadata = readFileSync(metaPath, 'utf8');
  assert.ok(userPath.endsWith('.user.js'));
  assert.ok(source.startsWith('// ==UserScript=='));
  assert.equal(source.indexOf('// ==UserScript=='), source.lastIndexOf('// ==UserScript=='));
  assert.equal(metadata.trimEnd(), source.slice(0, source.indexOf('// ==/UserScript==')
    + '// ==/UserScript=='.length));
  const gm = 'GM';
  for (const grant of ['xmlHttpRequest', 'getValue', 'setValue', 'addStyle']) {
    assert.match(source, new RegExp(`^// @grant ${gm}\\.${grant}$`, 'm'));
  }
  assert.deepEqual([...source.matchAll(/^\/\/ @match (.+)$/gm)].map((match) => match[1]),
    ['https://www.youtube.com/*']);
  assert.equal(source.includes('chrome.'), false);
  assert.equal(source.includes('browser.runtime'), false);
  assert.equal(/^\s*(?:import|export)\s/m.test(source), false);
  assert.match(source, /\.fiq-chip/);
  assert.match(source, /\.fiq-userscript-dialog/);
});
