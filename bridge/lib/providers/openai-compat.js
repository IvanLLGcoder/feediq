// OpenAI-compatible chat-completions provider.
//
// Serves two selectable providers with identical wire behaviour: `fireworks`
// (a preset base URL and model) and `openai-compat` (user-supplied base URL and
// model). `response_format: {type: 'json_object'}` plus the schema constrains
// the reply; reasoning models still wrap answers in think tags or fences, which
// the strict parsers reject, so both are stripped here.

import { postJson } from './index.js';

const MAX_TOKENS = 16384;

/**
 * @param {{settings: any, keys: any, log: (...a: any[]) => void, name: string}} deps
 */
export function createOpenAiCompatProvider({ settings, keys, name }) {
  const baseUrl = () => settings.baseUrlFor(name);
  const apiKey = () => keys.get(name, baseUrl());

  return {
    name,
    /**
     * @param {string} prompt
     * @param {{model: string, effort?: string, schema?: object|null, timeoutMs: number}} options
     * @returns {Promise<string>}
     */
    async call(prompt, { model, effort, schema, timeoutMs }) {
      const url = baseUrl();
      if (!url) throw new Error(`${name} base URL not set`);
      const key = apiKey();
      if (!key) throw new Error(`${name} API key not set (add it in the extension options)`);
      /** @type {any} */
      const body = {
        model,
        max_tokens: MAX_TOKENS,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }],
      };
      if (schema) body.response_format = { type: 'json_object', schema };
      // DeepSeek V4 hybrids think at high effort by default; hold them at the
      // same effort as the rest of the pipeline.
      if (/deepseek-v4/i.test(model) && effort) body.reasoning_effort = effort;

      const data = await postJson(`${url}/chat/completions`, {
        Authorization: `Bearer ${key}`,
      }, body, timeoutMs, name);

      const message = data.choices?.[0]?.message;
      const text = typeof message?.content === 'string' ? message.content : '';
      if (!text.trim()) throw new Error(`${name} returned no text`);
      return text
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/^\s*```(?:json)?\s*/i, '')
        .replace(/\s*```\s*$/, '')
        .trim();
    },
    readiness() {
      if (!baseUrl()) return { ready: false, reason: 'no base URL configured' };
      if (!settings.modelFor(name)) return { ready: false, reason: 'no model configured' };
      if (!apiKey()) return { ready: false, reason: 'API key not set for this base URL' };
      return { ready: true };
    },
    shutdown() { /* stateless */ },
  };
}
