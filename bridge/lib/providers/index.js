// Provider router plus the shared primitives every provider needs.
//
// Hard invariants enforced here rather than in each provider:
//   - binary resolution is LAZY (per call) and shell-free: no `which`, no
//     shell string, just a PATH walk with fs;
//   - every CLI child runs in a fresh empty temp directory with an explicitly
//     constructed minimal environment and `shell: false`;
//   - FEEDIQ_OFFLINE=1 fails CLOSED: no binary may be spawned unless a
//     FEEDIQ_*_BIN variable names it, and no request may leave 127.0.0.1;
//   - error text from any provider passes redactSecrets before it can reach a
//     log line or an HTTP body.

import { spawn } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { redactSecrets } from '../security.js';
import { createCodexProvider } from './codex.js';
import { createClaudeProvider } from './claude.js';
import { createAnthropicProvider } from './anthropic.js';
import { createOpenAiCompatProvider } from './openai-compat.js';

/** Wall-clock cap for one grade or refine provider attempt. */
export const GRADE_TIMEOUT_MS = Number(process.env.FEEDIQ_GRADE_TIMEOUT_MS || 150000);
/** Wall-clock cap for one fact-check provider attempt. */
export const FACTCHECK_TIMEOUT_MS = Number(process.env.FEEDIQ_FACTCHECK_TIMEOUT_MS || 540000);
/** Reasoning effort used for every task; medium beat low on full transcripts. */
export const DEFAULT_EFFORT = 'medium';

/** Cap on captured child output; a runaway child must not eat the heap. */
const MAX_CHILD_OUTPUT = 4 * 1024 * 1024;

/** @returns {boolean} true when the bridge must not reach the network. */
export function isOffline() {
  return process.env.FEEDIQ_OFFLINE === '1';
}

const isExecutableFile = (candidate) => {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch { return false; }
};

/**
 * Resolve a CLI binary, lazily and without a shell.
 * Order: FEEDIQ_*_BIN (absolute) -> explicit settings path (absolute) -> PATH walk.
 * @param {{name: string, envVar: string, settingsPath?: string}} options
 * @returns {{path: string, source: string}}
 */
export function resolveBinary({ name, envVar, settingsPath = '' }) {
  const fromEnv = process.env[envVar];
  if (fromEnv) {
    if (!path.isAbsolute(fromEnv)) throw new Error(`${envVar} must be an absolute path`);
    if (!isExecutableFile(fromEnv)) throw new Error(`${envVar}=${fromEnv} is not executable`);
    return { path: fromEnv, source: envVar };
  }
  // Fail closed: offline runs may only use a binary named explicitly by env.
  if (isOffline())
    throw new Error(`FEEDIQ_OFFLINE=1: refusing to spawn "${name}" — set ${envVar} to an absolute path`);
  if (settingsPath) {
    if (!path.isAbsolute(settingsPath)) throw new Error(`${name} path must be absolute`);
    if (!isExecutableFile(settingsPath)) throw new Error(`${settingsPath} is not executable`);
    return { path: settingsPath, source: 'settings' };
  }
  const entries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of entries) {
    const candidate = path.join(dir, name);
    if (isExecutableFile(candidate)) return { path: candidate, source: 'PATH' };
  }
  throw new Error(`"${name}" not found on PATH (set ${envVar} or the explicit path in settings)`);
}

/**
 * Guard for the one attacker-reachable element of a CLI child's argv: the
 * settings-supplied model id, handed to `--model <id>` / `-m <id>`. An
 * option-shaped value is promoted back into a flag by yargs-style parsers, so
 * it must never reach a child. settings.js already rejects it at the door;
 * this is the last line of defence for values written by an older build.
 * @param {unknown} value
 * @param {string} label
 * @returns {string} the value, unchanged
 */
export function assertArgSafe(value, label) {
  const text = String(value ?? '');
  if (!text) throw new Error(`${label} must not be empty`);
  if (text.startsWith('-')) throw new Error(`${label} must not start with "-"`);
  return text;
}

/**
 * Minimal, explicitly constructed child environment. NEVER `...process.env`:
 * a sandboxed agent inherits whatever it is handed, including credentials.
 * @param {string} [passthrough] at most one provider-specific variable
 * @returns {Record<string, string>}
 */
export function buildChildEnv(passthrough = '') {
  /** @type {Record<string, string>} */
  const env = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || homedir(),
    LANG: process.env.LANG || 'en_US.UTF-8',
    TMPDIR: process.env.TMPDIR || tmpdir(),
  };
  if (passthrough && process.env[passthrough]) env[passthrough] = process.env[passthrough];
  return env;
}

/** Children currently alive, so a shutdown can reap every one of them. */
const activeChildren = new Map(); // child -> temp dir

/** Kill every live child and remove its scratch directory. */
export function killAllChildren() {
  for (const [child, dir] of activeChildren) {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
  activeChildren.clear();
}

/** @returns {number} live CLI children (tests assert the concurrency ceiling) */
export function activeChildCount() {
  return activeChildren.size;
}

/**
 * Create the empty scratch directory a CLI child runs in. Never the data dir:
 * an agent can read its own cwd.
 * @returns {string}
 */
export function makeScratchDir() {
  return mkdtempSync(path.join(tmpdir(), 'feediq-'));
}

/**
 * Run a CLI child with an ended-stdin prompt and collect its output.
 * @param {{bin: string, args: string[]|((dir: string) => string[]), prompt: string,
 *   timeoutMs: number, passthroughEnv?: string, collectFile?: string,
 *   label: string, log?: (...a: any[]) => void}} options
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, file: string}>}
 */
export function runChild(options) {
  const {
    bin, args, prompt, timeoutMs, passthroughEnv = '', collectFile = '', label, log = () => {},
  } = options;
  return new Promise((resolve, reject) => {
    const dir = makeScratchDir();
    const argv = typeof args === 'function' ? args(dir) : args;
    let child;
    try {
      child = spawn(bin, argv, {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: buildChildEnv(passthroughEnv),
        shell: false,
      });
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      reject(error);
      return;
    }
    activeChildren.set(child, dir);

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let file = '';
      if (collectFile) {
        try { file = readFileSync(path.join(dir, collectFile), 'utf8'); } catch { /* none written */ }
      }
      activeChildren.delete(child);
      rmSync(dir, { recursive: true, force: true });
      fn(fn === resolve ? { ...value, file } : value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length < MAX_CHILD_OUTPUT) stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < MAX_CHILD_OUTPUT) stderr += chunk;
    });
    child.on('error', (error) => finish(reject, error));
    // An open stdin pipe hangs the CLIs; argv fails on long transcripts. The
    // prompt therefore goes through stdin and stdin is explicitly ended.
    child.stdin.on('error', (error) => {
      if (error.code !== 'EPIPE') log(`${label} stdin error: ${redactSecrets(error.message)}`);
    });
    child.stdin.end(prompt);
    child.on('close', (code) => {
      if (timedOut) {
        finish(reject, Object.assign(
          new Error(`${label} timed out after ${timeoutMs}ms with no output`),
          { timeout: true },
        ));
        return;
      }
      finish(resolve, { code, stdout, stderr });
    });
  });
}

/**
 * POST JSON to an HTTP provider. Enforces the offline guard and redacts the
 * response body before it can reach an error message.
 * @param {string} url
 * @param {Record<string, string>} headers
 * @param {unknown} body
 * @param {number} timeoutMs
 * @param {string} label
 * @returns {Promise<any>}
 */
export async function postJson(url, headers, body, timeoutMs, label) {
  let parsedUrl;
  try { parsedUrl = new URL(url); }
  catch { throw new Error(`${label}: invalid endpoint URL`); }
  if (isOffline() && !['127.0.0.1', 'localhost', '[::1]'].includes(parsedUrl.hostname))
    throw new Error(`FEEDIQ_OFFLINE=1: refusing to call ${parsedUrl.host}`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let text;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    text = await response.text();
  } catch (error) {
    throw Object.assign(
      new Error(controller.signal.aborted
        ? `${label} timed out after ${timeoutMs}ms`
        : `${label} network error: ${redactSecrets(error.message)}`),
      { timeout: controller.signal.aborted },
    );
  } finally { clearTimeout(timer); }
  if (!response.ok)
    throw new Error(`${label} HTTP ${response.status}: ${redactSecrets(text).slice(0, 300)}`);
  try { return JSON.parse(text); }
  catch { throw new Error(`${label} returned non-JSON output`); }
}

/** A provider replied successfully, but its model output failed parsing or validation. */
export class ProviderResponseError extends Error {
  /** @param {string} message @param {{cause?: unknown}} [options] */
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'ProviderResponseError';
  }
}

/**
 * Remaining wall time one provider attempt may consume. Queueing and earlier
 * attempts share the same absolute deadline; finalization keeps its own reserve.
 * @param {number} deadline absolute Date.now()-compatible deadline
 * @param {{maxMs: number, headroomMs: number, label: string, now?: number}} options
 * @returns {number}
 */
export function remainingAttemptTimeout(deadline, options) {
  const { maxMs, headroomMs, label, now = Date.now() } = options;
  const remaining = Math.floor(deadline - now - headroomMs);
  if (!Number.isFinite(remaining) || remaining <= 0)
    throw Object.assign(new Error(`${label} request deadline exhausted`), {
      timeout: true,
      status: 504,
    });
  return Math.min(maxMs, remaining);
}

/**
 * Strict-JSON discipline: parse the reply, and on a parse failure ask once more
 * with an explicit "output ONLY the JSON object" hint. Provider transport,
 * HTTP, readiness and configuration failures propagate unchanged: only a
 * dedicated failure raised after `run()` returned successfully can retry.
 * @template T
 * @param {{run: (strict: boolean) => Promise<string>, parse: (text: string) => T,
 *   label: string, log?: (...a: any[]) => void}} options
 * @returns {Promise<T>}
 */
export async function strictRetry({ run, parse, label, log = () => {} }) {
  const parseResponse = (text) => {
    try { return parse(text); }
    catch (cause) {
      throw new ProviderResponseError(
        `${label} response was not parseable: ${cause?.message || cause}`,
        { cause },
      );
    }
  };
  const first = await run(false);
  try {
    return parseResponse(first);
  } catch (error) {
    if (!(error instanceof ProviderResponseError)) throw error;
    log(`${label} strict retry: ${redactSecrets(error.message)}`);
    return parseResponse(await run(true));
  }
}

/**
 * Build the provider router.
 * @param {{settings: any, keys: any, log: (...a: any[]) => void}} deps
 * @returns {{runLLM: (prompt: string, options?: object) => Promise<string>,
 *   readiness: () => {provider: string, model: string, ready: boolean, reason?: string},
 *   shutdown: () => void}}
 */
export function createProviderRouter({ settings, keys, log }) {
  const providers = {
    codex: createCodexProvider({ settings, log }),
    claude: createClaudeProvider({ settings, log }),
    anthropic: createAnthropicProvider({ settings, keys, log }),
    fireworks: createOpenAiCompatProvider({ settings, keys, log, name: 'fireworks' }),
    'openai-compat': createOpenAiCompatProvider({ settings, keys, log, name: 'openai-compat' }),
  };

  const pick = (name) => {
    const provider = providers[name];
    if (!provider) throw new Error(`unknown provider: ${name}`);
    return provider;
  };

  return {
    /**
     * Single entry point for all model work.
     * @param {string} prompt
     * @param {{effort?: string, schema?: object|null, task?: 'grade'|'refine'|'factcheck',
     *   timeoutMs?: number}} [options]
     */
    async runLLM(prompt, options = {}) {
      const {
        effort = DEFAULT_EFFORT, schema = null, task = 'grade',
        timeoutMs = task === 'factcheck' ? FACTCHECK_TIMEOUT_MS : GRADE_TIMEOUT_MS,
      } = options;
      const name = settings.provider();
      if (task === 'factcheck' && !settings.isCliProvider(name))
        throw Object.assign(
          new Error('fact-check needs a CLI provider (Codex or Claude Code)'),
          { status: 409 },
        );
      const provider = pick(name);
      return provider.call(prompt, {
        model: settings.modelFor(name),
        effort,
        schema,
        // Live web search is enabled for fact-check only.
        webSearch: task === 'factcheck',
        timeoutMs,
        task,
      });
    },
    readiness() {
      const name = settings.provider();
      const model = settings.modelFor(name);
      try {
        const state = pick(name).readiness();
        return { provider: name, model, ...state };
      } catch (error) {
        return { provider: name, model, ready: false, reason: redactSecrets(error.message) };
      }
    },
    shutdown() {
      for (const provider of Object.values(providers)) provider.shutdown?.();
      killAllChildren();
    },
  };
}
