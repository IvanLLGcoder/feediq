// Anthropic Messages API over raw HTTP.
//
// The bridge is deliberately zero-dependency, so this is a hand-rolled call
// against POST {baseUrl}/v1/messages rather than the SDK. `output_config.format`
// carries the JSON schema (the deprecated top-level `output_format` is not
// used) and `output_config.effort` maps 1:1 from the reasoning-effort levels
// the CLI providers take.
//
// The key is fetched per call and is BOUND to the configured base URL: if the
// base URL changed, the key store returns nothing and the call fails loudly
// rather than sending a credential to an endpoint it was not entered for.

import { postJson } from './index.js';

const API_VERSION = '2023-06-01';
const MAX_TOKENS = 16000;

/**
 * @param {{settings: any, keys: any, log: (...a: any[]) => void}} deps
 */
export function createAnthropicProvider({ settings, keys }) {
  const baseUrl = () => settings.baseUrlFor('anthropic');
  const apiKey = () => keys.get('anthropic', baseUrl());

  return {
    name: 'anthropic',
    /**
     * @param {string} prompt
     * @param {{model: string, effort?: string, schema?: object|null, timeoutMs: number}} options
     * @returns {Promise<string>}
     */
    async call(prompt, { model, effort, schema, timeoutMs }) {
      const key = apiKey();
      if (!key) throw new Error('anthropic API key not set (add it in the extension options)');
      /** @type {any} */
      const body = {
        model,
        max_tokens: MAX_TOKENS,
        messages: [{ role: 'user', content: prompt }],
      };
      const outputConfig = {};
      if (effort) outputConfig.effort = effort;
      if (schema) outputConfig.format = { type: 'json_schema', schema };
      if (Object.keys(outputConfig).length) body.output_config = outputConfig;

      const data = await postJson(`${baseUrl()}/v1/messages`, {
        'x-api-key': key,
        'anthropic-version': API_VERSION,
      }, body, timeoutMs, 'anthropic');

      if (data.stop_reason === 'refusal')
        throw new Error(`anthropic refused: ${data.stop_details?.explanation || data.stop_details?.category || 'no detail'}`);
      if (data.stop_reason === 'max_tokens')
        throw new Error('anthropic output truncated at max_tokens');
      const text = (data.content || [])
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('');
      if (!text.trim()) throw new Error('anthropic returned no text');
      return text;
    },
    readiness() {
      if (!baseUrl()) return { ready: false, reason: 'no base URL configured' };
      if (!apiKey()) return { ready: false, reason: 'API key not set for this base URL' };
      if (!settings.modelFor('anthropic')) return { ready: false, reason: 'no model configured' };
      return { ready: true };
    },
    shutdown() { /* stateless */ },
  };
}
