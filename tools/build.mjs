// Builds the loadable extension trees under dist/<target>/ and zips them.
//
//   node tools/build.mjs --target=all|chrome|firefox|userscript [--no-zip] [--dev]
//                        [--main-world-fetch]
//
// Contract with the other streams (SPEC.md "Build, manifests, install, CI"):
//   - the four JS entries are bundled as IIFE, never ESM: MV3 content scripts
//     and the Firefox event page are classic scripts;
//   - src/content/styles.css is COPIED, never imported by esbuild — the
//     manifest injects it and I2 must not import it from JS;
//   - the merged manifest is the validation oracle: every path it names must
//     exist in the built tree or the build fails loudly.
// Output is never minified: AMO review (and human review) needs readable
// sources, and the bundles are small enough that it does not matter.
import * as esbuild from 'esbuild';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extension', 'src');
const ICONS = path.join(ROOT, 'extension', 'icons');
const DIST = path.join(ROOT, 'dist');

const TARGETS = ['chrome', 'firefox'];
const USERSCRIPT_DIR = path.join(DIST, 'userscript');
const REPOSITORY_URL = 'https://github.com/IvanLLGcoder/feediq';

/** esbuild browser targets per extension target. */
const ESBUILD_TARGET = {
  // Chrome MV3 service workers; 111 is comfortably below any MV3 baseline.
  chrome: ['chrome111'],
  // manifest.firefox.json pins strict_min_version 128.0.
  firefox: ['firefox128'],
};

/** Source entry points keyed by their pinned package output path (without .js). */
const ENTRIES = {
  'content/main': 'entries/extension-content.js',
  'background/main': 'background/main.js',
  'options/options': 'entries/extension-options.js',
  'popup/popup': 'entries/extension-popup.js',
};

/**
 * Directories whose NON-.js files are copied verbatim into the build.
 * .js files there are either entry points or bundled dependencies.
 */
const ASSET_DIRS = ['content', 'options', 'popup'];

// ---------------------------------------------------------------------------
// args
// ---------------------------------------------------------------------------

/**
 * @param {string[]} argv raw process.argv.slice(2)
 * @returns {{targets: string[], userscript: boolean, zip: boolean, dev: boolean,
 *   mainWorldFetch: boolean}}
 */
export function parseArgs(argv) {
  let target = 'all';
  let zip = true;
  let dev = false;
  let mainWorldFetch = process.env.FIQ_MAIN_WORLD_FETCH === '1';
  for (const arg of argv) {
    if (arg.startsWith('--target=')) target = arg.slice('--target='.length);
    else if (arg === '--no-zip') zip = false;
    else if (arg === '--dev') dev = true;
    else if (arg === '--main-world-fetch') mainWorldFetch = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  const userscript = target === 'all' || target === 'userscript';
  const targets = target === 'all' ? [...TARGETS] : target === 'userscript' ? [] : [target];
  for (const t of targets) {
    if (!TARGETS.includes(t)) {
      throw new Error(`unknown target: ${t} (use chrome, firefox, userscript or all)`);
    }
  }
  return { targets, userscript, zip, dev, mainWorldFetch };
}

/**
 * Build the exact userscript metadata block. Keeping this function pure makes
 * version and grant consistency directly testable without parsing the bundle.
 * @param {{version:string,description:string,author?:string}} pkg
 * @returns {string}
 */
export function userscriptMetadata(pkg) {
  const gm = 'GM';
  return [
    '// ==UserScript==',
    '// @name FeedIQ',
    `// @namespace ${REPOSITORY_URL}`,
    `// @version ${pkg.version}`,
    `// @description ${pkg.description}`,
    `// @author ${pkg.author || 'Ivan LLGcoder'}`,
    '// @license MIT',
    `// @homepageURL ${REPOSITORY_URL}`,
    `// @supportURL ${REPOSITORY_URL}/issues`,
    '// @match https://www.youtube.com/*',
    '// @run-at document-idle',
    '// @inject-into content',
    '// @noframes',
    `// @grant ${gm}.xmlHttpRequest`,
    `// @grant ${gm}.getValue`,
    `// @grant ${gm}.setValue`,
    `// @grant ${gm}.addStyle`,
    `// @downloadURL ${REPOSITORY_URL.replace('github.com', 'raw.githubusercontent.com')}/main/dist/userscript/feediq.user.js`,
    `// @updateURL ${REPOSITORY_URL.replace('github.com', 'raw.githubusercontent.com')}/main/dist/userscript/feediq.meta.js`,
    '// ==/UserScript==',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// manifest merge
// ---------------------------------------------------------------------------

/**
 * Deep-merges an overlay onto a base manifest. Plain objects merge key-wise;
 * arrays concatenate with duplicates removed (that is what makes the chrome
 * overlay's `host_permissions` an ADDITION rather than a replacement); scalars
 * are overwritten by the overlay.
 * @param {unknown} base
 * @param {unknown} overlay
 * @returns {unknown}
 */
export function deepMerge(base, overlay) {
  if (Array.isArray(base) && Array.isArray(overlay)) {
    const out = [...base];
    for (const item of overlay) {
      const key = JSON.stringify(item);
      if (!out.some((existing) => JSON.stringify(existing) === key)) out.push(item);
    }
    return out;
  }
  if (isPlainObject(base) && isPlainObject(overlay)) {
    const out = { ...base };
    for (const [k, v] of Object.entries(overlay)) {
      out[k] = k in base ? deepMerge(base[k], v) : v;
    }
    return out;
  }
  return overlay;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Collects every in-package path a manifest references, so the build can prove
 * the tree is loadable before anyone drags it into a browser.
 * @param {Record<string, any>} manifest
 * @returns {string[]} package-relative paths, deduplicated
 */
export function manifestPaths(manifest) {
  const out = new Set();
  const add = (p) => {
    if (typeof p === 'string' && p && !p.includes('*') && !/^[a-z]+:/i.test(p)) out.add(p);
  };
  for (const p of Object.values(manifest.icons ?? {})) add(p);
  add(manifest.action?.default_popup);
  for (const p of Object.values(manifest.action?.default_icon ?? {})) add(p);
  add(manifest.options_ui?.page);
  add(manifest.options_page);
  add(manifest.background?.service_worker);
  for (const p of manifest.background?.scripts ?? []) add(p);
  for (const cs of manifest.content_scripts ?? []) {
    for (const p of cs.js ?? []) add(p);
    for (const p of cs.css ?? []) add(p);
  }
  for (const war of manifest.web_accessible_resources ?? []) {
    for (const p of war.resources ?? []) add(p);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------

/**
 * Is the MAIN-world InnerTube fallback compiled into this target?
 *
 * Firefox needs it: its isolated world does not reliably carry the credentials
 * the endpoint demands, and the client only reaches for the fallback after the
 * isolated single-auth and dual-auth attempts have both been rejected. Chrome
 * has never needed it, so it stays out of that build unless asked for.
 * @param {string} target
 * @param {boolean} forced value of --main-world-fetch / FIQ_MAIN_WORLD_FETCH
 * @returns {boolean}
 */
export function mainWorldFor(target, forced) {
  return target === 'firefox' || forced === true;
}

/**
 * @param {string} target 'chrome' | 'firefox'
 * @param {{zip: boolean, dev: boolean, mainWorldFetch: boolean}} opts
 * @returns {Promise<{outDir: string, zipPath: string|null, version: string}>}
 */
export async function buildTarget(target, opts) {
  const pkg = readJSON(path.join(ROOT, 'package.json'));
  const base = readJSON(path.join(ROOT, 'extension', 'manifest.base.json'));
  if (String(base.version) !== String(pkg.version)) {
    throw new Error('extension/manifest.base.json version must match package.json');
  }
  const overlay = readJSON(path.join(ROOT, 'extension', `manifest.${target}.json`));
  const mainWorld = mainWorldFor(target, opts.mainWorldFetch);
  const manifest = deepMerge(base, overlay);
  const version = String(pkg.version);
  manifest.version = version;
  const outDir = path.join(DIST, target);

  const missing = Object.values(ENTRIES).filter((entry) => !existsSync(path.join(SRC, entry)));
  if (missing.length) {
    throw new Error(
      `missing entry point(s) under extension/src: ${missing.join(', ')}\n` +
        'Another stream has not landed these yet.',
    );
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  await esbuild.build({
    entryPoints: Object.fromEntries(Object.entries(ENTRIES)
      .map(([output, entry]) => [output, path.join(SRC, entry)])),
    outbase: SRC,
    outdir: outDir,
    bundle: true,
    // IIFE, not ESM: MV3 content scripts and Firefox background.scripts are
    // classic scripts. The Chrome SW could be a module, but one format for all
    // four entries keeps the manifest overlays trivial.
    format: 'iife',
    platform: 'browser',
    target: ESBUILD_TARGET[target],
    minify: false,
    sourcemap: opts.dev ? 'inline' : false,
    legalComments: 'inline',
    logLevel: 'warning',
    define: {
      FIQ_TARGET: JSON.stringify(target),
      'globalThis.FIQ_TARGET': JSON.stringify(target),
      // The MAIN-world fetch fallback is a real Firefox requirement, not a
      // debug switch: Firefox's isolated world does not always carry the
      // credentials the InnerTube endpoint demands, and the client only reaches
      // for it after the isolated single-auth and dual-auth attempts have both
      // been rejected. Shipping it off by default meant the documented recovery
      // path could never run for an actual Firefox user. `--main-world-fetch`
      // (or FIQ_MAIN_WORLD_FETCH=1) still forces it on for the other targets.
      FIQ_MAIN_WORLD_FETCH: JSON.stringify(mainWorld),
      'globalThis.FIQ_MAIN_WORLD_FETCH': JSON.stringify(mainWorld),
    },
  });

  // styles.css and the options/popup HTML+CSS are copied, never bundled.
  for (const dir of ASSET_DIRS) {
    copyAssets(path.join(SRC, dir), path.join(outDir, dir));
  }
  if (!existsSync(ICONS)) {
    throw new Error('extension/icons is missing — run: node tools/gen-icons.mjs');
  }
  cpSync(ICONS, path.join(outDir, 'icons'), { recursive: true });

  writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const absent = manifestPaths(manifest).filter((p) => !existsSync(path.join(outDir, p)));
  if (absent.length) {
    throw new Error(`manifest references missing file(s) in dist/${target}: ${absent.join(', ')}`);
  }

  let zipPath = null;
  if (opts.zip) {
    zipPath = path.join(DIST, `feediq-${target}-${version}.zip`);
    zipDirectory(outDir, zipPath);
  }
  return { outDir, zipPath, version };
}

/**
 * Bundle the Safari userscript and emit its metadata-only update descriptor.
 * The canonical content stylesheet is loaded through a virtual module so the
 * extension targets continue to copy it instead of acquiring a JS CSS import.
 * @param {{dev:boolean}} opts
 * @returns {Promise<{outDir:string,userPath:string,metaPath:string,version:string}>}
 */
export async function buildUserscript(opts) {
  const pkg = readJSON(path.join(ROOT, 'package.json'));
  const metadata = userscriptMetadata(pkg);
  const entry = path.join(SRC, 'userscript', 'main.js');
  if (!existsSync(entry)) throw new Error('missing extension/src/userscript/main.js');

  rmSync(USERSCRIPT_DIR, { recursive: true, force: true });
  mkdirSync(USERSCRIPT_DIR, { recursive: true });
  const userPath = path.join(USERSCRIPT_DIR, 'feediq.user.js');
  const metaPath = path.join(USERSCRIPT_DIR, 'feediq.meta.js');
  await esbuild.build({
    entryPoints: [entry],
    outfile: userPath,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['safari15.4'],
    minify: false,
    sourcemap: opts.dev ? 'inline' : false,
    legalComments: 'inline',
    logLevel: 'warning',
    banner: { js: metadata.trimEnd() },
    loader: { '.css': 'text' },
    define: {
      FIQ_TARGET: JSON.stringify('userscript'),
      'globalThis.FIQ_TARGET': JSON.stringify('userscript'),
      FIQ_MAIN_WORLD_FETCH: 'false',
      'globalThis.FIQ_MAIN_WORLD_FETCH': 'false',
    },
    plugins: [{
      name: 'feediq-content-css-text',
      setup(build) {
        build.onResolve({ filter: /^fiq:content-css$/ }, () => ({
          path: 'content-styles.css',
          namespace: 'fiq-css',
        }));
        build.onLoad({ filter: /.*/, namespace: 'fiq-css' }, () => ({
          contents: readFileSync(path.join(SRC, 'content', 'styles.css'), 'utf8'),
          loader: 'text',
        }));
      },
    }],
  });
  writeFileSync(metaPath, metadata);

  const built = readFileSync(userPath, 'utf8');
  if (!built.startsWith(metadata.trimEnd())) throw new Error('userscript metadata is not at byte zero');
  if (built.split('// ==UserScript==').length !== 2) {
    throw new Error('userscript metadata block was emitted more than once');
  }
  return { outDir: USERSCRIPT_DIR, userPath, metaPath, version: String(pkg.version) };
}

/**
 * Copies every non-.js file from a source directory (recursively) — .js is
 * esbuild's job.
 * @param {string} from
 * @param {string} to
 */
function copyAssets(from, to) {
  if (!existsSync(from)) return;
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyAssets(src, dest);
    } else if (!entry.name.endsWith('.js') && !entry.name.endsWith('.mjs')) {
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(src, dest);
    }
  }
}

/**
 * @param {string} file
 * @returns {any}
 */
function readJSON(file) {
  if (!existsSync(file)) throw new Error(`missing ${path.relative(ROOT, file)}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

// ---------------------------------------------------------------------------
// zip
// ---------------------------------------------------------------------------

/**
 * Zips a directory's contents (not the directory itself). Prefers the system
 * `zip`; falls back to a minimal in-process writer so the build never depends
 * on what happens to be installed on a CI image.
 * @param {string} dir
 * @param {string} zipPath
 */
export function zipDirectory(dir, zipPath) {
  rmSync(zipPath, { force: true });
  // Deliberately NOT the system `zip`: it stamps each entry with the current
  // time, so two builds of the identical tree produce different bytes and the
  // published checksums cannot be reproduced. RELEASING.md promises they can
  // be, and Firefox review checks exactly this. The writer below zeroes the
  // timestamps and walks the tree in a fixed order.
  writeZip(dir, zipPath);
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * @param {Buffer} buf
 * @returns {number} unsigned CRC-32
 */
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/**
 * @param {string} dir
 * @param {string} prefix
 * @returns {string[]} POSIX-style relative paths of every file below dir
 */
function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  )) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

/**
 * Minimal deflate-only ZIP writer (no zip64; extension packages are tiny).
 * @param {string} dir
 * @param {string} zipPath
 */
function writeZip(dir, zipPath) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const rel of listFiles(dir)) {
    const data = readFileSync(path.join(dir, rel));
    const deflated = deflateRawSync(data, { level: 9 });
    const useStore = deflated.length >= data.length;
    const payload = useStore ? data : deflated;
    const method = useStore ? 0 : 8;
    const name = Buffer.from(rel, 'utf8');
    const crc = crc32(data);

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mtime — zeroed for reproducible zips
    lfh.writeUInt16LE(0x0021, 12); // mdate = 1980-01-01
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(name.length, 26);
    lfh.writeUInt16LE(0, 28);
    local.push(lfh, name, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4); // version made by
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x0021, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(data.length, 24);
    cdh.writeUInt16LE(name.length, 28);
    cdh.writeUInt32LE(((0o100644 << 16) >>> 0), 38); // external attrs: regular file 0644
    cdh.writeUInt32LE(offset, 42);
    central.push(cdh, name);

    offset += lfh.length + name.length + payload.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length / 2, 8);
  eocd.writeUInt16LE(central.length / 2, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  mkdirSync(path.dirname(zipPath), { recursive: true });
  writeFileSync(zipPath, Buffer.concat([...local, centralBuf, eocd]));
}

// ---------------------------------------------------------------------------
// entry
// ---------------------------------------------------------------------------

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    for (const target of opts.targets) {
      const { outDir, zipPath } = await buildTarget(target, opts);
      const bytes = zipPath ? statSync(zipPath).size : 0;
      console.log(
        `built ${path.relative(ROOT, outDir)}` +
          (zipPath ? ` -> ${path.relative(ROOT, zipPath)} (${bytes} bytes)` : ''),
      );
    }
    if (opts.userscript) {
      const { userPath, metaPath } = await buildUserscript(opts);
      console.log(`built ${path.relative(ROOT, userPath)} + ${path.relative(ROOT, metaPath)}`);
    }
  } catch (error) {
    // Build failures are configuration problems, not crashes: one readable
    // line beats a stack trace (esbuild already printed its own diagnostics).
    console.error(`build failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
