// Claude Code CLI provider.
//
// Headless single-shot: `claude -p --output-format json --model <model>` with
// the prompt on an explicitly ended stdin pipe. The answer sits in the `result`
// field of the JSON envelope (verified shape, RESEARCH.md).
//
// Tools are allowlisted per task and never wider: no tools at all for grading
// and profile refines, WebSearch only for fact-checks. No permission-bypass
// flag is ever passed - the CLI's own defaults stay in force.

import { redactSecrets } from '../security.js';
import { assertArgSafe, resolveBinary, runChild } from './index.js';

/** The one provider variable a claude child may inherit. */
const PASSTHROUGH_ENV = 'CLAUDE_CONFIG_DIR';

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
        // Empty allowlist = no tools. Quoted list form for the search case.
        '--allowedTools', webSearch ? 'WebSearch' : '',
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
