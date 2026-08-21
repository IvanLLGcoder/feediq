import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FeedPage } from './pages/feed-page.mjs';
import { WatchPage } from './pages/watch-page.mjs';
import { BridgeProcess } from './lib/bridge-process.mjs';
import {
  createExtensionContext,
  createUserscriptContext,
  loadPlaywright,
} from './lib/browser-harness.mjs';
import { startFixtureServer } from './lib/fixture-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const USER_PATH = path.join(ROOT, 'dist', 'userscript', 'feediq.user.js');
const CHROME_DIR = path.join(ROOT, 'dist', 'chrome');
const SUMMARY = 'It walks through one mechanism and shows the measurements.';

class AssertionFailure extends Error {
  constructor(label, cause) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.label = label;
    this.cause = cause;
  }
}

async function check(label, action) {
  try {
    await action();
    console.log(`ok - ${label}`);
  } catch (error) {
    throw new AssertionFailure(label, error);
  }
}

function fatalConsoleEntries(logs) {
  return logs.filter((line) => /\buncaught\]|console\.error\]|trusted\s*types|trustedscript/i.test(line));
}

async function bridgeGrades(bridge, ids) {
  const result = await bridge.nodeRequest({
    method: 'POST',
    url: `http://127.0.0.1:${bridge.port}/grades`,
    headers: { 'X-FeedIQ-Token': bridge.token },
    data: JSON.stringify({ ids }),
  });
  assert.equal(result.status, 200);
  return result.response.grades;
}

const resources = {
  bridge: null,
  fixture: null,
  browser: null,
  extension: null,
  userDataDir: null,
  pageLogs: [],
};

let failure = null;
const playwright = await loadPlaywright();
if (!playwright) {
  console.log('FeedIQ e2e skipped: install playwright-core and its Chromium browser, then run npm run e2e again.');
  process.exit(0);
}

try {
  await check('built userscript and Chrome artifacts are present', () => {
    assert.ok(existsSync(USER_PATH), 'missing dist/userscript/feediq.user.js; run node tools/build.mjs --target=all');
    assert.ok(existsSync(path.join(CHROME_DIR, 'manifest.json')), 'missing dist/chrome; run node tools/build.mjs --target=all');
  });

  resources.bridge = new BridgeProcess();
  await resources.bridge.start();
  resources.fixture = await startFixtureServer();
  resources.browser = await playwright.chromium.launch({ headless: true });
  const userscriptSource = readFileSync(USER_PATH, 'utf8');

  const paired = await createUserscriptContext({
    browser: resources.browser,
    bridge: resources.bridge,
    fixture: resources.fixture,
    source: userscriptSource,
    token: resources.bridge.token,
  });
  resources.pageLogs.push(paired.logs);
  const feedPage = await paired.newPage('userscript feed');
  const feed = new FeedPage(feedPage);
  await feedPage.goto(`${resources.fixture.loopbackOrigin}/`, { waitUntil: 'domcontentloaded' });

  await check('userscript chips every gradeable feed tile and skips Shorts/live tiles', async () => {
    await feed.waitForGrades(25000);
    assert.equal(await feed.chips().count(), await feed.gradeableTiles().count());
    assert.equal(await feed.skippedTiles().locator('.fiq-chip').count(), 0);
  });

  await check('userscript chip numbers match the real bridge responses', async () => {
    const snapshots = await feed.chipSnapshot();
    const responses = await feedPage.evaluate(() => globalThis.__e2eBridgeResponses
      .filter((entry) => new URL(entry.request.url).pathname === '/grade')
      .map((entry) => ({ id: entry.requestBody.videoId, iq: entry.response.response.iq })));
    const byId = new Map(responses.map((entry) => [entry.id, entry.iq]));
    assert.equal(byId.size, snapshots.length);
    for (const chip of snapshots) assert.equal(chip.text, String(Math.round(byId.get(chip.id))));
  });

  await check('userscript chip colour band follows the configured threshold', async () => {
    const snapshots = await feed.chipSnapshot();
    for (const chip of snapshots) {
      assert.equal(chip.state, 'high');
      assert.equal(chip.background, 'rgba(20, 138, 58, 0.92)');
    }
  });

  await check('userscript chip hover shows four axes and the summary', async () => {
    const tip = await feed.showFirstTooltip();
    for (const text of ['insight 8', 'depth 7', 'craft 6', 'novelty 5', SUMMARY]) {
      assert.match(tip, new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
  });

  const watchPage = await paired.newPage('userscript watch');
  const watch = new WatchPage(watchPage);
  await watchPage.goto(`${resources.fixture.loopbackOrigin}/watch?v=E2EVID00001`, {
    waitUntil: 'domcontentloaded',
  });
  await check('userscript watch panel replaces the original description', async () => {
    await watch.waitForGrade();
    assert.equal(await watch.panel().count(), 1);
    assert.equal(await watch.original().isHidden(), true);
    assert.match(await watch.panel().textContent(), /FeedIQ/);
    assert.equal(await watch.sidebarGradeableTiles().locator('.fiq-chip').count(), 1);
    assert.equal(await watch.sidebarSkippedTiles().locator('.fiq-chip').count(), 0);
  });
  await check('userscript watch panel restores the original description text', async () => {
    await watch.restoreOriginal();
    assert.equal(await watch.original().textContent(),
      'ORIGINAL_FIXTURE_DESCRIPTION: bolts, measurements, and conclusions.');
    assert.equal(await watch.original().isVisible(), true);
  });
  await paired.context.close();

  const unpaired = await createUserscriptContext({
    browser: resources.browser,
    bridge: resources.bridge,
    fixture: resources.fixture,
    source: userscriptSource,
    token: '',
  });
  resources.pageLogs.push(unpaired.logs);
  const unpairedPage = await unpaired.newPage('userscript unpaired');
  await unpairedPage.goto(`${resources.fixture.loopbackOrigin}/`, { waitUntil: 'domcontentloaded' });
  await check('unpaired userscript shows actionable pairing copy and stops spinning', async () => {
    await unpairedPage.waitForFunction(() => {
      const chips = [...document.querySelectorAll(
        'ytd-rich-item-renderer[data-fixture-kind="gradeable"] .fiq-chip',
      )];
      return chips.length === 3 && chips.every((chip) => chip.dataset.fiqState === 'error');
    }, null, { timeout: 10000 });
    const chip = unpairedPage.locator('.fiq-chip').first();
    await chip.hover();
    const text = await unpairedPage.locator('.fiq-tip').textContent();
    assert.match(text, /bridge not paired \(paste the pairing token in FeedIQ options\)/);
    assert.doesNotMatch(text, /bridge HTTP 401|generic error/i);
    assert.equal(await unpairedPage.locator('.fiq-spin').count(), 0);
  });
  await unpaired.context.close();

  await resources.bridge.stop();
  const offline = await createUserscriptContext({
    browser: resources.browser,
    bridge: resources.bridge,
    fixture: resources.fixture,
    source: userscriptSource,
    token: resources.bridge.token,
  });
  resources.pageLogs.push(offline.logs);
  const offlinePage = await offline.newPage('userscript offline');
  await offlinePage.goto(`${resources.fixture.loopbackOrigin}/`, { waitUntil: 'domcontentloaded' });
  await check('stopped bridge produces one page-level offline notice', async () => {
    await offlinePage.locator('.fiq-offline-notice').waitFor({ state: 'visible', timeout: 12000 });
    assert.equal(await offlinePage.locator('.fiq-offline-notice').count(), 1);
    assert.equal(await offlinePage.locator('ytd-rich-item-renderer .fiq-offline-notice').count(), 0);
  });
  await resources.bridge.start(resources.bridge.port);
  await check('offline notice clears after the real bridge returns', async () => {
    await offlinePage.locator('.fiq-offline-notice').waitFor({ state: 'detached', timeout: 40000 });
    assert.equal(await offlinePage.locator('.fiq-offline-notice').count(), 0);
  });
  await offline.context.close();

  await check('userscript attempts no network host beyond its page origin and bridge', () => {
    assert.deepEqual([...paired.unexpected, ...unpaired.unexpected, ...offline.unexpected], []);
  });
  await check('userscript pages have no uncaught errors or Trusted Types violations', () => {
    const bad = fatalConsoleEntries([paired.logs, unpaired.logs, offline.logs].flat());
    assert.deepEqual(bad, []);
  });

  resources.userDataDir = mkdtempSync(path.join(tmpdir(), 'feediq-e2e-chrome-'));
  resources.extension = await createExtensionContext({
    chromium: playwright.chromium,
    bridge: resources.bridge,
    fixture: resources.fixture,
    extensionDir: CHROME_DIR,
    userDataDir: resources.userDataDir,
  });
  resources.pageLogs.push(resources.extension.logs);
  await check('Chrome MV3 extension loads in headless Chromium', () => {
    assert.match(resources.extension.extensionId, /^[a-p]{32}$/);
  });

  const extensionFeedPage = await resources.extension.newPage('extension feed');
  const extensionFeed = new FeedPage(extensionFeedPage);
  await extensionFeedPage.goto(`${resources.fixture.loopbackOrigin}/`, { waitUntil: 'domcontentloaded' });
  await check('extension chips every gradeable feed tile and skips Shorts/live tiles', async () => {
    await extensionFeed.waitForGrades(15000);
    assert.equal(await extensionFeed.chips().count(), await extensionFeed.gradeableTiles().count());
    assert.equal(await extensionFeed.skippedTiles().locator('.fiq-chip').count(), 0);
  });
  await check('extension chip numbers and colour band match the bridge and thresholds', async () => {
    const snapshots = await extensionFeed.chipSnapshot();
    const grades = await bridgeGrades(resources.bridge, snapshots.map((chip) => chip.id));
    for (const chip of snapshots) {
      assert.equal(chip.text, String(Math.round(grades[chip.id].grade.iq)));
      assert.equal(chip.state, 'high');
      assert.equal(chip.background, 'rgba(20, 138, 58, 0.92)');
    }
  });
  await check('extension chip hover shows four axes and the summary', async () => {
    const tip = await extensionFeed.showFirstTooltip();
    for (const text of ['insight 8', 'depth 7', 'craft 6', 'novelty 5', SUMMARY]) {
      assert.ok(tip.includes(text), `tooltip is missing ${text}`);
    }
  });

  const extensionWatchPage = await resources.extension.newPage('extension watch');
  const extensionWatch = new WatchPage(extensionWatchPage);
  await extensionWatchPage.goto(`${resources.fixture.loopbackOrigin}/watch?v=E2EVID00001`, {
    waitUntil: 'domcontentloaded',
  });
  await check('extension watch panel replaces the original description', async () => {
    await extensionWatch.waitForGrade();
    assert.equal(await extensionWatch.panel().count(), 1);
    assert.equal(await extensionWatch.original().isHidden(), true);
    assert.equal(await extensionWatch.sidebarGradeableTiles().locator('.fiq-chip').count(), 1);
    assert.equal(await extensionWatch.sidebarSkippedTiles().locator('.fiq-chip').count(), 0);
  });
  await check('extension watch panel restores the original description text', async () => {
    await extensionWatch.restoreOriginal();
    assert.equal(await extensionWatch.original().textContent(),
      'ORIGINAL_FIXTURE_DESCRIPTION: bolts, measurements, and conclusions.');
  });
  await check('extension attempts no network host beyond its page origin and bridge', () => {
    assert.deepEqual(resources.extension.unexpected, []);
  });
  await check('extension pages have no uncaught errors or Trusted Types violations', () => {
    assert.deepEqual(fatalConsoleEntries(resources.extension.logs), []);
  });
} catch (error) {
  const label = error instanceof AssertionFailure ? error.label : 'e2e harness setup';
  const cause = error instanceof AssertionFailure ? error.cause : error;
  failure = {
    label,
    error: cause,
    pageLog: resources.pageLogs.flat().join('\n'),
    bridgeLog: resources.bridge?.log() || '',
  };
} finally {
  try { await resources.extension?.context.close(); } catch { /* preserve the first failure */ }
  try { await resources.browser?.close(); } catch { /* preserve the first failure */ }
  try { await resources.fixture?.close(); } catch { /* preserve the first failure */ }
  try { await resources.bridge?.close(); } catch { /* preserve the first failure */ }
  if (resources.userDataDir) rmSync(resources.userDataDir, { recursive: true, force: true });
}

if (failure) {
  console.error(`not ok - ${failure.label}: ${failure.error?.stack || failure.error}`);
  console.error('--- page console log ---');
  console.error(failure.pageLog || '(empty)');
  console.error('--- bridge log ---');
  console.error(failure.bridgeLog || '(empty)');
  process.exit(1);
}
