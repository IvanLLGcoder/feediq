// Installs the FeedIQ bridge as a per-user background service.
//
//   node bridge/install/install.mjs [--dry-run] [--data-dir <path>]
//
// macOS: copies the bridge into the data directory and registers a LaunchAgent.
// The copy is not cosmetic — launchd-started processes get no TCC grants, so a
// server.js sitting in ~/Desktop or ~/Documents simply fails to open. The data
// directory is already the one place the bridge must be able to read and write.
//
// Linux: prints a systemd --user unit instead of installing one, because the
// unit's placement depends on how the user's session is set up.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const BRIDGE_SRC = path.join(ROOT, 'bridge');

/** launchd job label; also the plist basename. */
export const LABEL = 'com.feediq.bridge';

/** Directories prepended to the installing shell's PATH for the agent. */
const FALLBACK_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

/** Bridge sources copied into the data dir. `install/` is deliberately absent. */
const COPY = ['server.js', 'lib'];

/**
 * The bridge's default data directory, mirroring SPEC's rule exactly — the
 * installer must not invent a second answer to this question.
 * @returns {string}
 */
export function defaultDataDir() {
  if (process.platform === 'darwin') {
    return path.join(homedir(), 'Library', 'Application Support', 'feediq');
  }
  const xdg = process.env.XDG_DATA_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'feediq');
  return path.join(homedir(), '.local', 'share', 'feediq');
}

/**
 * @returns {string} absolute path of the LaunchAgent plist
 */
export function plistPath() {
  return path.join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
}

/**
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{dryRun: boolean, dataDir: string, custom: boolean}}
 */
export function parseArgs(argv) {
  let dryRun = false;
  let dataDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--data-dir') dataDir = argv[++i];
    else if (arg.startsWith('--data-dir=')) dataDir = arg.slice('--data-dir='.length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (dataDir !== null && !dataDir) throw new Error('--data-dir needs a path');
  return {
    dryRun,
    dataDir: dataDir ? path.resolve(dataDir) : defaultDataDir(),
    custom: Boolean(dataDir),
  };
}

/**
 * Composes the agent's PATH: the installing shell's entries first (that is
 * where a user-installed `codex` or `claude` usually lives), then the standard
 * locations launchd would otherwise miss.
 * @param {string} [shellPath] defaults to process.env.PATH
 * @returns {string}
 */
export function composePath(shellPath = process.env.PATH ?? '') {
  const seen = new Set();
  const out = [];
  for (const entry of [...shellPath.split(':'), ...FALLBACK_PATH]) {
    const dir = entry.trim();
    // Reject control characters and relative entries: neither belongs in a
    // background daemon's PATH, and both would corrupt the plist.
    if (!dir || !path.isAbsolute(dir) || /[\u0000-\u001f]/.test(dir)) continue;
    if (seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out.join(':');
}

/**
 * @param {string} value
 * @returns {string} XML text-node-safe value
 */
export function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Renders the LaunchAgent plist from the template.
 * @param {{nodeBin: string, serverJs: string, workingDir: string, agentPath: string,
 *          logPath: string, launchdLogPath: string, extraArgs?: string[]}} vars
 * @returns {string}
 */
export function renderPlist(vars) {
  const template = readFileSync(path.join(HERE, `${LABEL}.plist.tmpl`), 'utf8');
  const extra = (vars.extraArgs ?? [])
    .map((arg) => `    <string>${xmlEscape(arg)}</string>\n`)
    .join('');
  const values = {
    LABEL,
    NODE_BIN: xmlEscape(vars.nodeBin),
    SERVER_JS: xmlEscape(vars.serverJs),
    EXTRA_PROGRAM_ARGUMENTS: extra,
    WORKING_DIRECTORY: xmlEscape(vars.workingDir),
    PATH: xmlEscape(vars.agentPath),
    LOG_PATH: xmlEscape(vars.logPath),
    // launchd's own capture of stdout/stderr goes to a SEPARATE file: the
    // bridge's redacted bridge.log must never also receive whatever a crashing
    // Node process happens to print.
    LAUNCHD_LOG_PATH: xmlEscape(vars.launchdLogPath),
  };
  const rendered = template.replace(/\{\{(\w+)\}\}/g, (match, key) =>
    key in values ? values[key] : match,
  );
  const leftover = rendered.match(/\{\{\w+\}\}/g);
  if (leftover) throw new Error(`plist template has unfilled placeholders: ${leftover.join(', ')}`);
  return rendered;
}

/**
 * @param {string} dataDir
 * @returns {{dataDir: string, appDir: string, serverJs: string, logPath: string,
 *            launchdLogPath: string, tokenPath: string, nodeBin: string,
 *            agentPath: string}}
 */
export function plan(dataDir) {
  const appDir = path.join(dataDir, 'app');
  return {
    dataDir,
    appDir,
    serverJs: path.join(appDir, 'server.js'),
    logPath: path.join(dataDir, 'bridge.log'),
    launchdLogPath: path.join(dataDir, 'launchd.log'),
    tokenPath: path.join(dataDir, 'pairing-token'),
    // Absolute interpreter path: launchd has no shell and no version manager.
    nodeBin: process.execPath,
    agentPath: composePath(),
  };
}

/**
 * Copies server.js + lib/ into the data dir, replacing whatever was there.
 * @param {string} appDir
 */
function copyBridge(appDir) {
  mkdirSync(appDir, { recursive: true, mode: 0o700 });
  for (const item of COPY) {
    const from = path.join(BRIDGE_SRC, item);
    if (!existsSync(from)) throw new Error(`missing bridge/${item} — nothing to install`);
    cpSync(from, path.join(appDir, item), { recursive: true, force: true });
  }
}

/**
 * Harden an installed source tree without following symlinks outside it.
 * Regular files are private; directories remain traversable only by the user.
 * @param {string} root
 */
function hardenTree(root) {
  const stat = lstatSync(root);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    chmodSync(root, 0o700);
    for (const name of readdirSync(root)) hardenTree(path.join(root, name));
    return;
  }
  if (stat.isFile()) chmodSync(root, 0o600);
}

/**
 * Copy and harden every installer-owned data-dir artifact. launchd opens its
 * log itself, so it must exist privately before the job is bootstrapped.
 * @param {{appDir: string, launchdLogPath: string}} paths
 */
export function installBridgeFiles({ appDir, launchdLogPath }) {
  copyBridge(appDir);
  hardenTree(appDir);
  const fd = openSync(launchdLogPath, 'a', 0o600);
  closeSync(fd);
  chmodSync(launchdLogPath, 0o600);
}

/**
 * @param {string[]} args
 * @param {{ignoreFailure?: boolean}} [opts]
 * @returns {string|null} captured stdout, or null for an ignored failure
 */
function launchctl(args, opts = {}) {
  try {
    return execFileSync('launchctl', args, { encoding: 'utf8', stdio: 'pipe', shell: false });
  } catch (error) {
    if (opts.ignoreFailure) return null;
    throw new Error(`launchctl ${args.join(' ')} failed: ${error.message}`);
  }
}

/**
 * Does `launchctl print` show a live process rather than merely a loaded job?
 * @param {unknown} output
 * @returns {boolean}
 */
export function isLaunchdJobRunning(output) {
  return /^\s*state = running\s*$/m.test(String(output ?? ''))
    && /^\s*pid = \d+\s*$/m.test(String(output ?? ''));
}

/**
 * Wait for an authenticated health response. A token file only proves that one
 * startup reached token creation; it says nothing about port binding or SQLite.
 * @param {{tokenPath: string, port?: number, timeoutMs?: number,
 *   fetchImpl?: typeof fetch}} options
 * @returns {Promise<string|null>}
 */
export async function waitForHealth(options) {
  const {
    tokenPath, port = 8490, timeoutMs = 15000, fetchImpl = fetch,
  } = options;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(tokenPath)) {
      const token = readFileSync(tokenPath, 'utf8').trim();
      if (token) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(1000, deadline - Date.now()));
        try {
          const response = await fetchImpl(`http://127.0.0.1:${port}/health`, {
            headers: { 'X-FeedIQ-Token': token },
            signal: controller.signal,
          });
          const body = response.ok ? await response.json() : null;
          if (body?.ok === true && body?.paired === true) return token;
        } catch { /* service may still be starting */ }
        finally { clearTimeout(timer); }
      }
    }
    await new Promise((resolve) => { setTimeout(resolve, 250); });
  }
  return null;
}


/**
 * Poll until launchd no longer knows the job. `bootout` is asynchronous, and
 * bootstrapping over a job that is still being torn down fails.
 * @param {string} domain
 * @param {number} [timeoutMs]
 */
async function waitForJobGone(domain, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = launchctl(['print', `${domain}/${LABEL}`], { ignoreFailure: true });
    if (out === null) return;
    await new Promise((resolve) => { setTimeout(resolve, 200); });
  }
}

/**
 * Bootstrap the job, retrying the transient teardown race a few times. Any
 * other failure is raised immediately with launchctl's own message.
 * @param {string} domain
 * @param {string} target plist path
 */
async function bootstrapWithRetry(domain, target, attempts = 4) {
  for (let i = 1; ; i++) {
    try {
      launchctl(['bootstrap', domain, target]);
      return;
    } catch (err) {
      const transient = /Input\/output error|Bootstrap failed: 5\b/.test(String(err && err.message));
      if (!transient || i >= attempts) throw err;
      await new Promise((resolve) => { setTimeout(resolve, 500 * i); });
    }
  }
}

/**
 * @param {{dryRun: boolean, dataDir: string, custom: boolean}} opts
 */
async function installMacOS(opts) {
  const p = plan(opts.dataDir);
  const extraArgs = opts.custom ? ['--data-dir', opts.dataDir] : [];
  const plist = renderPlist({ ...p, workingDir: p.dataDir, extraArgs });
  const target = plistPath();

  if (opts.dryRun) {
    console.log(`# dry run — nothing written, launchctl not called`);
    console.log(`# data dir:   ${p.dataDir}`);
    console.log(`# app dir:    ${p.appDir}`);
    console.log(`# node:       ${p.nodeBin}`);
    console.log(`# plist:      ${target}`);
    for (const item of COPY) {
      if (!existsSync(path.join(BRIDGE_SRC, item))) console.log(`# WARNING missing bridge/${item}`);
    }
    console.log(plist);
    return;
  }

  mkdirSync(p.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(p.dataDir, 0o700);
  installBridgeFiles(p);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, plist, { mode: 0o644 });
  chmodSync(target, 0o644);

  const domain = `gui/${userInfo().uid}`;
  launchctl(['bootout', `${domain}/${LABEL}`], { ignoreFailure: true });
  // `bootout` returns before launchd has finished tearing the job down, and a
  // `bootstrap` that lands in that window fails with EIO — which is what a
  // second install, i.e. every upgrade, would hit. Wait for the job to actually
  // disappear, then still allow a retry.
  await waitForJobGone(domain);
  await bootstrapWithRetry(domain, target);
  launchctl(['kickstart', '-k', `${domain}/${LABEL}`]);

  const token = await waitForHealth({ tokenPath: p.tokenPath });
  if (!token)
    throw new Error(`bridge did not pass authenticated /health; check ${p.launchdLogPath} and ${p.logPath}`);
  const job = launchctl(['print', `${domain}/${LABEL}`]);
  if (!isLaunchdJobRunning(job))
    throw new Error(`authenticated /health passed but ${LABEL} is not a running launchd job`);

  console.log(`installed ${LABEL}`);
  console.log(`  bridge:   ${p.serverJs}`);
  console.log(`  data dir: ${p.dataDir}`);
  console.log(`  log:      ${p.logPath}`);
  console.log(`  launchd:  ${p.launchdLogPath}`);
  console.log(`  health:   curl -s http://127.0.0.1:8490/health`);
  console.log('');
  console.log('Pairing token (paste into the extension options page):');
  console.log(`  ${token}`);
}

/**
 * @param {{dataDir: string, custom: boolean}} opts
 */
function printLinuxInstructions(opts) {
  const p = plan(opts.dataDir);
  const extra = opts.custom ? ` --data-dir ${opts.dataDir}` : '';
  console.log('Linux: FeedIQ does not install a service for you. Run these:');
  console.log('');
  console.log(`  mkdir -p ${p.appDir} ~/.config/systemd/user`);
  console.log(`  cp -R bridge/server.js bridge/lib ${p.appDir}/`);
  console.log('  cat > ~/.config/systemd/user/feediq-bridge.service <<\'UNIT\'');
  console.log('  [Unit]');
  console.log('  Description=FeedIQ bridge');
  console.log('');
  console.log('  [Service]');
  console.log(`  ExecStart=${p.nodeBin} ${p.serverJs} --port 8490${extra}`);
  console.log(`  WorkingDirectory=${p.dataDir}`);
  console.log('  Restart=always');
  console.log('');
  console.log('  [Install]');
  console.log('  WantedBy=default.target');
  console.log('  UNIT');
  console.log('  systemctl --user enable --now feediq-bridge');
  console.log('');
  console.log(`Then read the pairing token from ${p.tokenPath}.`);
  console.log('No secrets belong in the unit file: the bridge reads its own key files.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const major = Number(process.versions.node.split('.')[0]);
    if (Number.isFinite(major) && major < 24) {
      throw new Error(`the bridge needs Node >= 24 (this is ${process.versions.node})`);
    }
    if (process.platform === 'darwin') await installMacOS(opts);
    else if (process.platform === 'linux') printLinuxInstructions(opts);
    else throw new Error(`unsupported platform: ${process.platform} (macOS and Linux only)`);
  } catch (error) {
    console.error(`install failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
