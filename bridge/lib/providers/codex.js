// Codex CLI provider.
//
// Two paths, ported from the prototype:
//   1. a persistent `codex mcp-server` child spoken to over stdio JSON-RPC —
//      this removes the ~12 s per-process floor of a fresh `codex exec` and
//      serves concurrent calls in parallel;
//   2. `codex exec` as the fallback whenever the persistent path fails; a
//      spawn or handshake failure pauses path 1 for a cooldown window.
// An MCP *timeout* never falls back to exec: it already consumed the whole
// budget, and re-uploading a full transcript would only double it.
//
// Every invocation is sandboxed read-only with approvals disabled, runs in a
// fresh empty temp cwd with a minimal env, and receives its prompt through an
// explicitly ended stdin pipe (argv fails on long transcripts; an open pipe
// hangs codex).

import { spawn } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../security.js';
import {
  assertArgSafe, buildChildEnv, makeScratchDir, resolveBinary, runChild,
} from './index.js';

const MCP_COOLDOWN_MS = 5 * 60 * 1000;
const MCP_HANDSHAKE_TIMEOUT_MS = 15000;
/** Only ever set by codex's own config: no config dir is passed any other way. */
const PASSTHROUGH_ENV = 'CODEX_HOME';

const mcpEnabled = () => process.env.FEEDIQ_CODEX_MCP !== '0';

/**
 * Config overrides applied to every codex call. The bridge must not inherit the
 * interactive config's reasoning effort, MCP servers or notify hooks.
 * @param {string} effort
 * @param {boolean} webSearch
 */
const codexOverrides = (effort, webSearch) => ({
  model_reasoning_effort: effort,
  notify: [],
  mcp_servers: {},
  ...(webSearch ? { web_search: 'live' } : {}),
});

/**
 * @param {{settings: any, log: (...a: any[]) => void}} deps
 */
export function createCodexProvider({ settings, log }) {
  /** @type {{child: any, ready: Promise<any>, pending: Map<number, any>, nextId: number, buffer: string, dir: string}|null} */
  let mcp = null;
  let mcpDownUntil = 0;

  const resolve = () => resolveBinary({
    name: 'codex',
    envVar: 'FEEDIQ_CODEX_BIN',
    settingsPath: settings.get().codexPath,
  });

  // ---- persistent `codex mcp-server` -------------------------------------

  const mcpSend = (state, message) => {
    try { state.child.stdin.write(`${JSON.stringify(message)}\n`); }
    catch { /* dying child: the exit handler rejects everything pending */ }
  };

  const mcpRequest = (state, method, params, timeoutMs) => new Promise((res, rej) => {
    const id = state.nextId;
    state.nextId += 1;
    const timer = setTimeout(() => {
      state.pending.delete(id);
      // A wedged call leaves its conversation stuck inside the server: restart it.
      try { state.child.kill('SIGKILL'); } catch { /* already gone */ }
      rej(Object.assign(new Error(`codex mcp ${method} timed out`), { timeout: true }));
    }, timeoutMs);
    state.pending.set(id, { resolve: res, reject: rej, timer });
    mcpSend(state, { jsonrpc: '2.0', id, method, params });
  });

  const mcpFail = (state, error) => {
    for (const entry of state.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    state.pending.clear();
    rmSync(state.dir, { recursive: true, force: true });
    if (mcp === state) mcp = null;
  };

  const mcpStart = () => {
    const dir = makeScratchDir();
    /** @type {any} */
    const state = { child: null, ready: null, pending: new Map(), nextId: 1, buffer: '', dir };
    try {
      const bin = resolve();
      // Unlike `codex exec`, mcp-server REQUIRES piped stdio: it is the protocol.
      state.child = spawn(bin.path, ['mcp-server'], {
        cwd: dir,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: buildChildEnv(PASSTHROUGH_ENV),
        shell: false,
      });
    } catch (error) {
      mcpDownUntil = Date.now() + MCP_COOLDOWN_MS;
      rmSync(dir, { recursive: true, force: true });
      state.ready = Promise.reject(error);
      state.ready.catch(() => {});
      return state;
    }
    state.child.stdin.on('error', () => {});
    state.child.on('error', (error) => {
      mcpDownUntil = Date.now() + MCP_COOLDOWN_MS;
      mcpFail(state, error);
    });
    state.child.on('exit', () => mcpFail(state, new Error('codex mcp-server exited')));
    state.child.stdout.setEncoding('utf8');
    state.child.stdout.on('data', (data) => {
      state.buffer += data;
      let at = state.buffer.indexOf('\n');
      while (at !== -1) {
        const line = state.buffer.slice(0, at);
        state.buffer = state.buffer.slice(at + 1);
        at = state.buffer.indexOf('\n');
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id != null && state.pending.has(message.id)) {
          const entry = state.pending.get(message.id);
          state.pending.delete(message.id);
          clearTimeout(entry.timer);
          entry.resolve(message);
        } else if (message.id != null && message.method) {
          // Server-initiated request (approval elicitation and friends): refuse
          // it explicitly rather than leaving the server waiting.
          mcpSend(state, {
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32601, message: 'unsupported' },
          });
        }
      }
    });
    state.ready = (async () => {
      const init = await mcpRequest(state, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'feediq-bridge', version: '1' },
      }, MCP_HANDSHAKE_TIMEOUT_MS);
      if (init.error) throw new Error(`initialize failed: ${init.error.message}`);
      mcpSend(state, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
      log(`codex mcp-server ready (pid ${state.child.pid})`);
      return state;
    })();
    state.ready.catch(() => {
      mcpDownUntil = Date.now() + MCP_COOLDOWN_MS;
      try { state.child.kill('SIGKILL'); } catch { /* already gone */ }
    });
    return state;
  };

  const mcpCall = async (prompt, { model, effort, webSearch, timeoutMs }) => {
    if (Date.now() < mcpDownUntil)
      throw Object.assign(new Error('persistent codex cooling down'), { quiet: true });
    if (!mcp) mcp = mcpStart();
    // A handshake failure must fall back to exec, so strip any timeout marker.
    const state = await mcp.ready.catch((error) => {
      throw new Error(`mcp not ready: ${error.message}`);
    });
    const response = await mcpRequest(state, 'tools/call', {
      name: 'codex',
      arguments: {
        prompt,
        model,
        sandbox: 'read-only',
        'approval-policy': 'never',
        config: codexOverrides(effort, webSearch),
      },
    }, timeoutMs);
    if (response.error)
      throw new Error(`codex mcp error: ${response.error.message || 'unknown'}`);
    const text = (response.result?.content || [])
      .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
      .map((item) => item.text)
      .join('');
    if (response.result?.isError)
      throw new Error(`codex mcp tool error: ${redactSecrets(text).slice(0, 200) || 'no detail'}`);
    if (!text.trim()) throw new Error('codex mcp returned no output');
    return text;
  };

  // ---- `codex exec` fallback ---------------------------------------------

  const runExec = async (prompt, { model, effort, schema, webSearch, timeoutMs }) => {
    const bin = resolve();
    const result = await runChild({
      bin: bin.path,
      args: (dir) => {
        const argv = [
          'exec',
          '-s', 'read-only',
          '--skip-git-repo-check',
          '-c', 'approval_policy="never"',
          '-c', 'mcp_servers={}',
          '-c', `model_reasoning_effort=${effort}`,
          '-c', 'notify=[]',
          '-m', assertArgSafe(model, 'codex model id'),
        ];
        if (webSearch) argv.push('-c', 'web_search=live');
        if (schema) {
          // Server-side schema enforcement: written into the child's own empty
          // scratch dir, which is removed with it.
          const file = path.join(dir, 'schema.json');
          writeFileSync(file, JSON.stringify(schema), { mode: 0o600 });
          argv.push('--output-schema', file);
        }
        argv.push('-o', 'out.md', '-');
        return argv;
      },
      prompt,
      timeoutMs,
      passthroughEnv: PASSTHROUGH_ENV,
      collectFile: 'out.md',
      label: 'codex exec',
      log,
    });
    const text = result.file || result.stdout;
    if (!text.trim()) {
      const detail = redactSecrets(result.stderr).trim().slice(0, 200);
      throw new Error(`codex exited ${result.code} with no output${detail ? `: ${detail}` : ''}`);
    }
    return text;
  };

  return {
    name: 'codex',
    /**
     * @param {string} prompt
     * @param {{model: string, effort: string, schema?: object|null,
     *   webSearch?: boolean, timeoutMs: number}} options
     * @returns {Promise<string>}
     */
    async call(prompt, options) {
      if (mcpEnabled()) {
        try {
          return await mcpCall(prompt, options);
        } catch (error) {
          // A tools/call timeout already spent the full budget: surface it so
          // the strict retry sees a timeout instead of doubling the work.
          if (error.timeout) throw error;
          if (!error.quiet) log(`persistent codex failed (${redactSecrets(error.message)}); using codex exec`);
        }
      }
      return runExec(prompt, options);
    },
    readiness() {
      const bin = resolve();
      return { ready: true, reason: undefined, binary: bin.path, source: bin.source };
    },
    shutdown() {
      if (!mcp) return;
      const state = mcp;
      mcp = null;
      try { state.child?.kill('SIGKILL'); } catch { /* already gone */ }
      rmSync(state.dir, { recursive: true, force: true });
    },
  };
}
