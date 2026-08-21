// Claude Code CLI provider.
//
// Headless single-shot: `claude -p --output-format json --model <model>` with
// the prompt on an explicitly ended stdin pipe. The answer sits in the `result`
// field of the JSON envelope (verified shape, RESEARCH.md).
//
// Tools are allowlisted per task and never wider: no tools at all for grading
// and profile refines, WebSearch only for fact-checks. Inherited settings and
// MCP configuration are disabled so user hooks or approvals cannot widen that
// inventory. No permission-bypass flag is ever passed.

import { redactSecrets } from '../security.js';
import { assertArgSafe, resolveBinary, runChild } from './index.js';

/** The one provider variable a claude child may inherit. */
const PASSTHROUGH_ENV = 'CLAUDE_CONFIG_DIR';

/** Inline inputs keep the child independent of every user/project config file. */
const EMPTY_SETTINGS = '{}';
const EMPTY_MCP_CONFIG = '{"mcpServers":{}}';

/** Defence in depth beside --tools; WebSearch is deliberately not denied. */
const DISALLOWED_TOOLS = 'Bash,Edit,Glob,Grep,NotebookEdit,Read,Task,WebFetch,Write';

/**
 * @param {{settings: any, log: (...a: any[]) => void}} deps
 */
export function createClaudeProvider({ settings, log }) {
  const resolve = () => resolveBinary({
    name: 'claude',
    envVar: 'FEEDIQ_CLAUDE_BIN',
    settingsPath: settings.get().claudePath,
  });

  /**
   * Pull the answer out of the `--output-format json` envelope.
   * @param {string} stdout
   * @returns {string}
   */
  const unwrap = (stdout) => {
    const text = stdout.trim();
    if (!text) return '';
    let envelope = null;
    try { envelope = JSON.parse(text); }
    catch {
      const match = text.match(/\{[\s\S]*\}/);
      if (match) {
        try { envelope = JSON.parse(match[0]); } catch { envelope = null; }
      }
    }
    if (!envelope || typeof envelope !== 'object') return text;
    if (envelope.is_error)
      throw new Error(`claude reported an error: ${redactSecrets(String(envelope.result ?? '')).slice(0, 200)}`);
    return typeof envelope.result === 'string' ? envelope.result : text;
  };

  return {
    name: 'claude',
    /**
     * @param {string} prompt
     * @param {{model: string, webSearch?: boolean, timeoutMs: number}} options
     * @returns {Promise<string>}
     */
    async call(prompt, { model, webSearch = false, timeoutMs }) {
      const bin = resolve();
      const args = [
        '-p',
        '--output-format', 'json',
        '--model', assertArgSafe(model, 'claude model id'),
        // --tools controls the complete built-in inventory. --allowedTools is
        // only a permission shortcut and must never be mistaken for a sandbox.
        '--tools', webSearch ? 'WebSearch' : '',
        '--disallowedTools', DISALLOWED_TOOLS,
        '--mcp-config', EMPTY_MCP_CONFIG,
        '--strict-mcp-config',
        '--setting-sources', '',
        '--settings', EMPTY_SETTINGS,
      ];
      const result = await runChild({
        bin: bin.path,
        args,
        prompt,
        timeoutMs,
        passthroughEnv: PASSTHROUGH_ENV,
        label: 'claude',
        log,
      });
      const text = unwrap(result.stdout);
      if (!text.trim()) {
        const detail = redactSecrets(result.stderr).trim().slice(0, 200);
        throw new Error(`claude exited ${result.code} with no output${detail ? `: ${detail}` : ''}`);
      }
      return text;
    },
    readiness() {
      const bin = resolve();
      return { ready: true, binary: bin.path, source: bin.source };
    },
    shutdown() { /* no persistent child */ },
  };
}
