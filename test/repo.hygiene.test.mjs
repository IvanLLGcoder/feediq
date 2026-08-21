// The acceptance greps, executed as tests rather than only in CI: the shipped
// tree must never carry an absolute personal path, a permission-bypass flag, a
// retired axis name, an HTML injection sink or a real-looking API key — and the
// port constant must stay mirrored across the three files that hard-code it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BANNED_CLI_FLAGS, BANNED_HTML_SINKS, PERSONAL_PATH_RE, RETIRED_AXIS_NAMES,
} from './helpers/banned.mjs';
import {
  deepMerge, mainWorldFor, manifestPaths, parseArgs, zipDirectory,
} from '../tools/build.mjs';
import { DEFAULT_BRIDGE_PORT } from '../extension/src/shared/constants.js';
import { PINNED_CHROME_ORIGIN } from '../bridge/lib/security.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Never scanned: build output, dependencies, VCS and the gitignored notes. */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'local']);
/** SPEC.md names the banned strings in order to ban them; CI excepts it too. */
const SPEC_EXCEPTIONS = new Set([
  path.join('docs', 'SPEC.md'),
  path.join('.github', 'workflows', 'ci.yml'),
]);

const TEXT_EXT = new Set([
  '.js', '.mjs', '.cjs', '.json', '.md', '.css', '.html', '.yml', '.yaml', '.tmpl', '.txt',
]);

/**
 * Every text file in the repository, as `{ rel, text }`.
 * @param {string} [dir]
 * @returns {{rel: string, text: string}[]}
 */
function textFiles(dir = ROOT) {
  /** @type {{rel: string, text: string}[]} */
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    const stats = statSync(full);
    if (stats.isDirectory()) { out.push(...textFiles(full)); continue; }
    if (!TEXT_EXT.has(path.extname(entry))) continue;
    out.push({ rel: path.relative(ROOT, full), text: readFileSync(full, 'utf8') });
  }
  return out;
}

const ALL_FILES = textFiles();
const scannable = () => ALL_FILES.filter((file) => !SPEC_EXCEPTIONS.has(file.rel));

/** @param {{rel: string, text: string}} file @param {string} needle */
const lineOf = (file, needle) => {
  const at = file.text.split('\n').findIndex((line) => line.includes(needle));
  return at < 0 ? '?' : at + 1;
};

test('the tree is large enough for these scans to be meaningful', () => {
  assert.ok(ALL_FILES.length > 40, `only ${ALL_FILES.length} files scanned`);
});

test('no absolute personal path is committed', () => {
  for (const file of ALL_FILES) {
    assert.equal(PERSONAL_PATH_RE.test(file.text), false,
      `${file.rel} contains an absolute personal home path`);
  }
});

test('no permission-bypass CLI flag appears anywhere', () => {
  for (const file of scannable()) {
    for (const flag of BANNED_CLI_FLAGS) {
      assert.equal(file.text.includes(flag), false,
        `${file.rel}:${lineOf(file, flag)} contains the banned flag ${flag}`);
    }
  }
});

test('no retired grading-axis name survives', () => {
  const patterns = RETIRED_AXIS_NAMES.map((name) => new RegExp(`\\b${name}\\b`, 'i'));
  for (const file of scannable()) {
    patterns.forEach((pattern, index) => {
      assert.equal(pattern.test(file.text), false,
        `${file.rel} still uses the retired name "${RETIRED_AXIS_NAMES[index]}"`);
    });
  }
});

test('no HTML injection sink exists under extension/src', () => {
  const sources = ALL_FILES.filter((file) => file.rel.startsWith(path.join('extension', 'src')));
  assert.ok(sources.length > 10);
  for (const file of sources) {
    for (const sink of BANNED_HTML_SINKS) {
      assert.equal(file.text.includes(sink), false,
        `${file.rel}:${lineOf(file, sink)} uses ${sink} — model output must go through textContent`);
    }
  }
});

test('no string shaped like a real API key is committed', () => {
  // The same three shapes CI scans for. Documentation and tests use the
  // explicit placeholders instead.
  const shapes = [/sk-ant-[A-Za-z0-9_-]{20,}/, /sk-[A-Za-z0-9]{32,}/, /fw_[A-Za-z0-9]{20,}/];
  for (const file of ALL_FILES) {
    for (const shape of shapes) {
      assert.equal(shape.test(file.text), false, `${file.rel} contains a real-looking key`);
    }
  }
});

test('styles.css is a plain stylesheet, never imported from JS', () => {
  for (const file of ALL_FILES) {
    if (!file.rel.endsWith('.js') && !file.rel.endsWith('.mjs')) continue;
    if (file.rel.startsWith('tools')) continue; // the build COPIES it by path
    assert.equal(/import\s[^\n]*styles\.css/.test(file.text), false,
      `${file.rel} imports styles.css — the manifest injects it`);
  }
  const css = ALL_FILES.find((file) => file.rel === path.join('extension', 'src', 'content', 'styles.css'));
  assert.ok(css, 'extension/src/content/styles.css is missing');
  // Every rule is scoped: nothing may style a bare YouTube selector.
  const selectors = css.text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((block) => block.split('{')[0].trim())
    .filter((head) => head && !head.startsWith('@') && !/^\d|%$/.test(head));
  for (const head of selectors) {
    for (const one of head.split(',')) {
      const selector = one.trim();
      if (!selector) continue;
      assert.ok(
        selector.includes('fiq') || selector === ':root' || selector.startsWith('html['),
        `unscoped CSS selector: ${selector}`,
      );
    }
  }
});

test('the default bridge port is mirrored in all three files that hard-code it', () => {
  const port = String(DEFAULT_BRIDGE_PORT);
  assert.equal(port, '8490');
  const mustMention = [
    path.join('extension', 'src', 'shared', 'constants.js'),
    path.join('bridge', 'server.js'),
    path.join('bridge', 'install', 'com.feediq.bridge.plist.tmpl'),
    'package.json',
  ];
  for (const rel of mustMention) {
    const file = ALL_FILES.find((candidate) => candidate.rel === rel);
    assert.ok(file, `${rel} is missing`);
    assert.ok(file.text.includes(port), `${rel} does not mention the default port ${port}`);
  }
  // No other port may be presented as the bridge default.
  const plist = ALL_FILES.find((f) => f.rel === mustMention[2]);
  assert.match(plist.text, /<string>--port<\/string>\s*<string>8490<\/string>/);
  // The live prototype deployments must stay untouched (Invariant 7).
  for (const file of ALL_FILES) {
    if (SPEC_EXCEPTIONS.has(file.rel)) continue;
    assert.equal(/\b847[78]\b/.test(file.text), false,
      `${file.rel} mentions a prototype bridge port`);
  }
});

test('the plist template carries no secret and no data-dir override', () => {
  const plist = readFileSync(
    path.join(ROOT, 'bridge', 'install', 'com.feediq.bridge.plist.tmpl'), 'utf8');
  assert.equal(/token|api[_-]?key|secret/i.test(plist.replace(/<!--[\s\S]*?-->/g, '')), false);
  assert.match(plist, /<key>PATH<\/key>/);
});

// --------------------------------------------------------------- manifests ---

const readJson = (...parts) => JSON.parse(readFileSync(path.join(ROOT, ...parts), 'utf8'));

test('the merged manifests match the pinned skeleton', () => {
  const base = readJson('extension', 'manifest.base.json');
  const chrome = deepMerge(base, readJson('extension', 'manifest.chrome.json'));
  const firefox = deepMerge(base, readJson('extension', 'manifest.firefox.json'));

  for (const manifest of [chrome, firefox]) {
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.name, 'FeedIQ');
    assert.equal(manifest.options_ui.page, 'options/options.html');
    assert.equal(manifest.options_ui.open_in_tab, true);
    assert.equal(manifest.action.default_popup, 'popup/popup.html');
    const [script] = manifest.content_scripts;
    assert.deepEqual(script.matches, ['*://www.youtube.com/*']);
    assert.deepEqual(script.js, ['content/main.js']);
    assert.deepEqual(script.css, ['content/styles.css']);
    // document_idle is load-bearing: the ytcfg inline scripts must exist.
    assert.equal(script.run_at, 'document_idle');
    assert.equal(script.all_frames, false);
  }

  assert.deepEqual(chrome.permissions, ['storage', 'clipboardWrite']);
  assert.equal(chrome.background.service_worker, 'background/main.js');
  assert.ok(chrome.host_permissions.includes('*://www.youtube.com/*'));
  assert.ok(chrome.host_permissions.includes('http://127.0.0.1/*'));
  assert.ok(typeof chrome.key === 'string' && chrome.key.length > 100,
    'the fixed "key" that pins the Chrome extension id is missing');
  assert.equal(chrome.background.scripts, undefined);

  assert.deepEqual(firefox.permissions, ['storage', 'clipboardWrite', 'scripting']);
  assert.deepEqual(firefox.background.scripts, ['background/main.js']);
  assert.equal(firefox.background.service_worker, undefined);
  assert.deepEqual(firefox.optional_host_permissions, ['http://127.0.0.1/*']);
  assert.equal(firefox.host_permissions.includes('http://127.0.0.1/*'), false,
    'Firefox asks for the loopback origin optionally, at runtime');
  assert.equal(firefox.browser_specific_settings.gecko.id, 'feediq@feediq.dev');
  assert.equal(firefox.browser_specific_settings.gecko.strict_min_version, '128.0');
  assert.deepEqual(
    firefox.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
  assert.equal(firefox.key, undefined, 'the Chrome id key must not ship to AMO');
});

test('the bridge allowlists exactly the id the shipped Chrome manifest key produces', () => {
  // Rotating the "key" silently changes the extension id. Without this the
  // build stays green while the bridge 403s every request from it (and keeps a
  // stale third-party id blessed), so the id is DERIVED here rather than
  // trusted: SHA-256 of the SPKI DER, first 16 bytes, each hex nibble a-p.
  const { key } = readJson('extension', 'manifest.chrome.json');
  assert.ok(typeof key === 'string' && key.length > 100, 'manifest.chrome.json has no "key"');
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  const id = [...digest].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  assert.match(id, /^[a-p]{32}$/);

  assert.equal(PINNED_CHROME_ORIGIN, `chrome-extension://${id}`,
    'bridge/lib/security.js allowlists a different id than manifest.chrome.json produces');
  const note = readFileSync(path.join(ROOT, 'extension', 'CHROME_EXTENSION_ID.txt'), 'utf8');
  assert.ok(note.includes(id), 'extension/CHROME_EXTENSION_ID.txt names a different id');
});

test('every path a manifest references exists as a source or a generated asset', () => {
  const base = readJson('extension', 'manifest.base.json');
  const built = {
    'content/main.js': ['extension', 'src', 'entries', 'extension-content.js'],
    'content/styles.css': ['extension', 'src', 'content', 'styles.css'],
    'background/main.js': ['extension', 'src', 'background', 'main.js'],
    'options/options.html': ['extension', 'src', 'options', 'options.html'],
    'popup/popup.html': ['extension', 'src', 'popup', 'popup.html'],
  };
  for (const target of ['chrome', 'firefox']) {
    const manifest = deepMerge(base, readJson('extension', `manifest.${target}.json`));
    const referenced = manifestPaths(manifest);
    assert.ok(referenced.length >= 8, `${target}: only ${referenced.length} paths referenced`);
    for (const rel of referenced) {
      const source = built[rel] ?? ['extension', ...rel.split('/')];
      assert.doesNotThrow(() => statSync(path.join(ROOT, ...source)),
        `${target} manifest references ${rel}, which has no source`);
    }
  }
});

test('the build CLI validates its own arguments', () => {
  assert.deepEqual(parseArgs(['--target=all']).targets, ['chrome', 'firefox']);
  assert.deepEqual(parseArgs(['--target=firefox']).targets, ['firefox']);
  assert.equal(parseArgs([]).zip, true);
  assert.equal(parseArgs(['--no-zip']).zip, false);
  // The Firefox MAIN-world fetch fallback is OFF unless asked for.
  assert.equal(parseArgs([]).mainWorldFetch, process.env.FIQ_MAIN_WORLD_FETCH === '1');
  assert.equal(parseArgs(['--main-world-fetch']).mainWorldFetch, true);
  assert.throws(() => parseArgs(['--target=safari']), /unknown target/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
});

test('deepMerge adds to arrays instead of replacing them', () => {
  assert.deepEqual(deepMerge({ a: [1, 2] }, { a: [2, 3] }), { a: [1, 2, 3] });
  assert.deepEqual(deepMerge({ a: { b: 1 } }, { a: { c: 2 } }), { a: { b: 1, c: 2 } });
  assert.deepEqual(deepMerge({ a: 1 }, { a: 2 }), { a: 2 });
});

test('package.json wires the pinned scripts and the zero-dependency bridge', () => {
  const pkg = readJson('package.json');
  assert.equal(pkg.type, 'module');
  assert.match(pkg.engines.node, />=\s*24/);
  assert.match(pkg.scripts.test, /node --test/);
  assert.match(pkg.scripts.test, /FEEDIQ_OFFLINE=1/);
  assert.match(pkg.scripts.test, /FEEDIQ_TEST=1/);
  assert.match(pkg.scripts.build, /tools\/build\.mjs --target=all/);
  // esbuild is the ONLY dependency, and it is a dev one.
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(Object.keys(pkg.devDependencies), ['esbuild']);
});

test('the bridge imports nothing outside node: builtins and its own tree', () => {
  const bridgeFiles = ALL_FILES.filter((file) => file.rel.startsWith('bridge')
    && (file.rel.endsWith('.js') || file.rel.endsWith('.mjs')));
  assert.ok(bridgeFiles.length > 10);
  for (const file of bridgeFiles) {
    for (const match of file.text.matchAll(/^import[^\n]*?from\s+'([^']+)'/gm)) {
      const specifier = match[1];
      assert.ok(specifier.startsWith('node:') || specifier.startsWith('.'),
        `${file.rel} imports "${specifier}" — the bridge must have zero npm dependencies`);
    }
  }
});

test('content scripts never fetch the bridge themselves', () => {
  const contentFiles = ALL_FILES.filter((file) => (
    file.rel.startsWith(path.join('extension', 'src', 'content'))
    || file.rel.startsWith(path.join('extension', 'src', 'yt'))
  ) && file.rel.endsWith('.js'));
  assert.ok(contentFiles.length > 5);
  for (const file of contentFiles) {
    assert.equal(/127\.0\.0\.1|localhost/.test(file.text), false,
      `${file.rel} addresses the bridge directly — all bridge HTTP goes through the background`);
  }
});

test('the MAIN-world fallback is compiled into Firefox and not into Chrome', () => {
  // It is Firefox's only recovery when the isolated world is refused; shipping
  // it off by default made the documented path unreachable for real users.
  assert.equal(mainWorldFor('firefox', false), true);
  assert.equal(mainWorldFor('chrome', false), false);
  assert.equal(mainWorldFor('chrome', true), true);
});

test('two builds of the same tree produce byte-identical zips', () => {
  // The published SHA256SUMS are only meaningful if anyone can reproduce them.
  // The system `zip` stamps entries with the current time, which silently broke
  // this once; the check is cheap enough to keep it from happening again.
  const dir = mkdtempSync(path.join(tmpdir(), 'feediq-zip-'));
  try {
    mkdirSync(path.join(dir, 'src', 'nested'), { recursive: true });
    writeFileSync(path.join(dir, 'src', 'a.txt'), 'alpha');
    writeFileSync(path.join(dir, 'src', 'nested', 'b.txt'), 'beta'.repeat(200));

    const first = path.join(dir, 'one.zip');
    const second = path.join(dir, 'two.zip');
    zipDirectory(path.join(dir, 'src'), first);
    zipDirectory(path.join(dir, 'src'), second);

    const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
    assert.equal(hash(first), hash(second));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
