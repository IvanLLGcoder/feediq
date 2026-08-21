// Removes the FeedIQ bridge service.
//
//   node bridge/install/uninstall.mjs [--dry-run] [--purge] [--data-dir <path>]
//
// Default behaviour stops and unregisters the LaunchAgent and deletes the
// installed copy of the bridge, but KEEPS the data directory: it holds the
// grade database, profile.md, the pairing token and llm-keys.json, and a user
// reinstalling after an upgrade expects all of that to survive. `--purge`
// deletes it, keys included.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { LABEL, defaultDataDir, plan, plistPath } from './install.mjs';

/**
 * @param {string[]} argv process.argv.slice(2)
 * @returns {{dryRun: boolean, purge: boolean, dataDir: string}}
 */
export function parseArgs(argv) {
  let dryRun = false;
  let purge = false;
  let dataDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--purge') purge = true;
    else if (arg === '--data-dir') dataDir = argv[++i];
    else if (arg.startsWith('--data-dir=')) dataDir = arg.slice('--data-dir='.length);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (dataDir !== null && !dataDir) throw new Error('--data-dir needs a path');
  return { dryRun, purge, dataDir: dataDir ? path.resolve(dataDir) : defaultDataDir() };
}

/**
 * Is a bootout failure the one harmless case: the service is already absent?
 * @param {any} error
 * @returns {boolean}
 */
export function isServiceNotFound(error) {
  const detail = `${error?.stderr || ''}\n${error?.message || ''}`;
  return /boot-out failed:\s*3:\s*no such process/i.test(detail)
    || /could not find service/i.test(detail)
    || /service[^\n]*not found/i.test(detail);
}

/**
 * Stop the service, ignoring only launchctl's recognized absent-service result.
 * @param {string} service
 * @param {typeof execFileSync} [exec]
 * @returns {boolean} true when stopped, false when it was already absent
 */
export function bootoutService(service, exec = execFileSync) {
  try {
    exec('launchctl', ['bootout', service], { encoding: 'utf8', stdio: 'pipe', shell: false });
    return true;
  } catch (error) {
    if (isServiceNotFound(error)) return false;
    const stderr = String(error?.stderr || '').trim();
    throw new Error(`launchctl bootout failed: ${stderr || error?.message || 'unknown error'}`);
  }
}

/**
 * @param {{dryRun: boolean, purge: boolean, dataDir: string}} opts
 * @param {{bootout?: typeof bootoutService, remove?: typeof rmSync,
 *   target?: string, uid?: number}} [deps]
 */
export function uninstallMacOS(opts, deps = {}) {
  const p = plan(opts.dataDir);
  const target = deps.target ?? plistPath();
  const domain = `gui/${deps.uid ?? userInfo().uid}`;
  const bootout = deps.bootout ?? bootoutService;
  const remove = deps.remove ?? rmSync;
  const steps = [
    `launchctl bootout ${domain}/${LABEL}`,
    `rm ${target}`,
    `rm -r ${p.appDir}`,
    opts.purge ? `rm -r ${p.dataDir}   # includes llm-keys.json and feediq.db` : null,
  ].filter(Boolean);

  if (opts.dryRun) {
    console.log('# dry run — nothing removed');
    for (const step of steps) console.log(`# ${step}`);
    return;
  }

  // This runs before any deletion: permissions and launchd failures must leave
  // the plist and installed bridge intact for diagnosis and a safe retry.
  bootout(`${domain}/${LABEL}`);
  remove(target, { force: true });
  remove(p.appDir, { recursive: true, force: true });
  if (opts.purge) remove(p.dataDir, { recursive: true, force: true });

  console.log(`removed ${LABEL}`);
  if (!opts.purge && existsSync(p.dataDir)) {
    console.log(`kept ${p.dataDir} (grades, profile.md, pairing token, API keys)`);
    console.log('run again with --purge to delete it');
  }
}

/**
 * @param {{purge: boolean, dataDir: string}} opts
 */
function printLinuxInstructions(opts) {
  const p = plan(opts.dataDir);
  console.log('Linux: remove the service you created manually:');
  console.log('');
  console.log('  systemctl --user disable --now feediq-bridge');
  console.log('  rm ~/.config/systemd/user/feediq-bridge.service');
  console.log(`  rm -r ${p.appDir}`);
  if (opts.purge) console.log(`  rm -r ${p.dataDir}   # includes llm-keys.json and feediq.db`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (process.platform === 'darwin') uninstallMacOS(opts);
    else if (process.platform === 'linux') printLinuxInstructions(opts);
    else throw new Error(`unsupported platform: ${process.platform} (macOS and Linux only)`);
  } catch (error) {
    console.error(`uninstall failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
