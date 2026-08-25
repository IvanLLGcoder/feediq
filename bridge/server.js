#!/usr/bin/env node
// FeedIQ bridge: the local HTTP service the extension talks to.
//
//   node server.js [--port 8490] [--data-dir <path>] [--allow-extension-origin <origin>]
//
// Zero npm dependencies, Node >= 24 (node:sqlite is unflagged from 24).
// Everything it owns lives in one 0700 data directory: the SQLite database,
// profile.md, llm-keys.json (0600), the pairing token and bridge.log.
//
// This module is importable: `start({port, dataDir})` returns a running
// instance and only the direct-run path auto-starts, so tests can bring up an
// ephemeral bridge on a temp directory.

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

import { openDatabase } from './lib/db.js';
import { createKeyStore } from './lib/keys.js';
import { createSettings } from './lib/settings.js';
import {
  isAllowedOrigin, redactSecrets, registerSecretSource, safeEqual,
} from './lib/security.js';
import { rollingWindow, slotLimiter } from './lib/limiter.js';
import { trimTranscript } from './lib/transcript-trim.js';
import {
  AXES, GRADE_SCHEMA, GRADE_VERSION, TRANSCRIPT_VERSION, buildPrompt, gradePayload,
  gradeContentHash, hasCurrentTranscript, isCurrentGrade, makeNonce, parseGrade, resolveDuration,
} from './lib/grades.js';
import {
  FACTCHECK_SCHEMA, FACTCHECK_VERSION, buildFactcheckPrompt, factcheckPayload, parseFactcheck,
} from './lib/factcheck.js';
import { createProfileStore } from './lib/profile.js';
import {
  FACTCHECK_TIMEOUT_MS, GRADE_TIMEOUT_MS, createProviderRouter,
  remainingAttemptTimeout, strictRetry,
} from './lib/providers/index.js';

/** Mirrors DEFAULT_BRIDGE_PORT in extension/src/shared/constants.js. */
export const DEFAULT_PORT = 8490;
/** Reported by /health; the extension shows it next to the status dot. */
export const VERSION = '0.2.2';

const MIN_NODE_MAJOR = 24;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_IDS = 100;
const MAX_SEGMENTS = 20000;
const MIN_TRANSCRIPT_CHARS = 40;
const GRADE_CONCURRENCY = 4;
const FACTCHECK_CONCURRENCY = 1;
const NEW_GRADES_PER_WINDOW = 30;
const NEW_GRADE_WINDOW_MS = 5 * 60 * 1000;
const VIDEO_ID_RE = /^[\w-]{11}$/;

// Client deadlines are 180 s / 600 s. Bridge work stops earlier so parsing,
// SQLite and the HTTP response cannot race the client's AbortController.
export const GRADE_REQUEST_BUDGET_MS = 170000;
export const FACTCHECK_REQUEST_BUDGET_MS = 570000;
const GRADE_FINALIZE_HEADROOM_MS = 5000;
const FACTCHECK_FINALIZE_HEADROOM_MS = 15000;

const requestError = (message, status = 400) => Object.assign(new Error(message), { status });

/**
 * Platform data directory: macOS Application Support, else XDG.
 * @returns {string}
 */
export function defaultDataDir() {
  if (process.platform === 'darwin')
    return path.join(homedir(), 'Library', 'Application Support', 'feediq');
  const xdg = process.env.XDG_DATA_HOME;
  return xdg ? path.join(xdg, 'feediq') : path.join(homedir(), '.local', 'share', 'feediq');
}

/**
 * @param {string[]} argv
 * @returns {{port: number, dataDir: string|null, allowExtensionOrigins: string[]}}
 */
export function parseArgs(argv) {
  let port = Number(process.env.FEEDIQ_PORT ?? DEFAULT_PORT);
  let dataDir = null;
  const allowExtensionOrigins = [];
  const value = (arg, index, name) => {
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    const next = argv[index + 1];
    if (next == null) throw new Error(`${name} needs a value`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = value(arg, i, '--port');
      if (!arg.includes('=')) i += 1;
      port = Number(raw);
    } else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      dataDir = value(arg, i, '--data-dir');
      if (!arg.includes('=')) i += 1;
    } else if (arg === '--allow-extension-origin' || arg.startsWith('--allow-extension-origin=')) {
      allowExtensionOrigins.push(value(arg, i, '--allow-extension-origin'));
      if (!arg.includes('=')) i += 1;
    }
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('--port must be an integer from 0 to 65535');
  return { port, dataDir, allowExtensionOrigins };
}

const assertNodeVersion = () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR)
    throw new Error(`FeedIQ needs Node ${MIN_NODE_MAJOR} or newer for node:sqlite `
      + `(this is Node ${process.versions.node})`);
};

/**
 * Append-only logger. Every line passes redactSecrets: bridge.log must never
 * hold key material, and video titles are a browsing history, so they appear
 * only when FEEDIQ_LOG_TITLES=1.
 * @param {string} dataDir
 */
function createLogger(dataDir) {
  const file = path.join(dataDir, 'bridge.log');
  const quiet = process.env.FEEDIQ_LOG_CONSOLE === '0';
  return (...parts) => {
    const line = redactSecrets(`${new Date().toISOString()} ${parts.map(String).join(' ')}`);
    try {
      appendFileSync(file, `${line}\n`, { mode: 0o600 });
      chmodSync(file, 0o600);
    } catch { /* logging must never break a request */ }
    if (!quiet) console.log(line);
  };
}

/** Titles are browsing history: logged only on explicit opt-in. */
const titleForLog = (title) => (process.env.FEEDIQ_LOG_TITLES === '1' && title
  ? ` "${String(title).slice(0, 60)}"`
  : '');

/**
 * Read or mint the pairing token (32 random bytes, hex, 0600).
 * @param {string} dataDir
 * @returns {{token: string, created: boolean}}
 */
function ensurePairingToken(dataDir) {
  const file = path.join(dataDir, 'pairing-token');
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    try { chmodSync(file, 0o600); } catch { /* best effort */ }
    if (existing) return { token: existing, created: false };
  }
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return { token, created: true };
}

const optionalText = (value, name, max) => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw requestError(`${name} must be a string`);
  return value.trim().slice(0, max) || null;
};

/**
 * Validate the optional `segments` array: shape only, no rewriting. Segment
 * text is already deduplicated and normalized by the extension.
 * @param {unknown} segments
 * @returns {{t?: number, text: string}[]|null}
 */
function validateSegments(segments) {
  if (segments == null) return null;
  if (!Array.isArray(segments)) throw requestError('segments must be an array');
  if (segments.length > MAX_SEGMENTS)
    throw requestError(`segments must hold at most ${MAX_SEGMENTS} entries`);
  return segments.map((segment, index) => {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment))
      throw requestError(`segments[${index}] must be an object`);
    if (typeof segment.text !== 'string')
      throw requestError(`segments[${index}].text must be a string`);
    const t = segment.t == null ? undefined : Number(segment.t);
    if (t !== undefined && !Number.isFinite(t))
      throw requestError(`segments[${index}].t must be a number`);
    return { t, text: segment.text };
  });
}

/**
 * Start a bridge instance.
 * @param {{port?: number, dataDir?: string, allowExtensionOrigins?: string[],
 *   host?: string}} [options]
 * @returns {Promise<{server: import('node:http').Server, port: number, dataDir: string,
 *   token: string, close: () => Promise<void>}>}
 */
export async function start(options = {}) {
  assertNodeVersion();
  const {
    port = DEFAULT_PORT, dataDir: requestedDir = null, allowExtensionOrigins = [],
    host = '127.0.0.1',
  } = options;

  const defaultDir = defaultDataDir();
  const dataDir = path.resolve(requestedDir ?? defaultDir);
  const usingDefaultDir = dataDir === path.resolve(defaultDir);
  if (usingDefaultDir && (process.env.FEEDIQ_TEST === '1' || process.env.NODE_ENV === 'test'))
    throw new Error('refusing to run tests against the default data dir — pass --data-dir');

  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  try { chmodSync(dataDir, 0o700); } catch { /* best effort */ }

  const log = createLogger(dataDir);
  const { token, created: tokenCreated } = ensurePairingToken(dataDir);
  const unregisterToken = registerSecretSource(() => [token]);

  const store = openDatabase(dataDir);
  const keys = createKeyStore(dataDir);
  const settings = createSettings({ store, keys, log });
  const providers = createProviderRouter({ settings, keys, log });

  const gradeLimiter = slotLimiter(GRADE_CONCURRENCY);
  const factcheckLimiter = slotLimiter(FACTCHECK_CONCURRENCY);
  const newGradeWindow = rollingWindow({
    max: NEW_GRADES_PER_WINDOW, windowMs: NEW_GRADE_WINDOW_MS,
  });

  const profile = createProfileStore({
    dataDir, store, runLLM: providers.runLLM, limiter: gradeLimiter, log,
  });
  profile.ensure();

  /** videoId + content hash -> in-flight grade promise. */
  const inflightGrades = new Map();
  /** videoId -> in-flight fact-check promise. */
  const inflightFactchecks = new Map();

  // ---------- validation helpers ------------------------------------------

  const isVideoId = (value) => typeof value === 'string' && VIDEO_ID_RE.test(value);
  // On the real data dir a TEST* id is always a mistake (a stray test run
  // pointed at production); on a temp dir the tests need those ids.
  const requireVideoId = (value) => {
    if (!isVideoId(value)) throw requestError('bad videoId');
    if (usingDefaultDir && /^TEST/i.test(value)) throw requestError('bad videoId');
    return value;
  };

  /**
   * Resolve the transcript for a grade or fact-check: the supplied one when
   * present, else the stored current-version one.
   * @param {unknown} provided
   * @param {any} row
   */
  const resolveTranscript = (provided, row) => {
    if (provided != null) {
      let text = null;
      if (typeof provided === 'string') text = provided;
      else if (typeof provided === 'object' && !Array.isArray(provided)) {
        if (typeof provided.text === 'string') text = provided.text;
        else if (Array.isArray(provided.segments))
          text = validateSegments(provided.segments).map((s) => s.text).join(' ');
      }
      if (text == null) throw requestError('transcript must be a string or {text, segments?}');
      const trimmed = trimTranscript(text);
      if (trimmed.normalizedText.length < MIN_TRANSCRIPT_CHARS)
        throw requestError('transcript missing or too short');
      return trimmed;
    }
    if (hasCurrentTranscript(row)) {
      const trimmed = trimTranscript(row.transcript);
      if (trimmed.normalizedText.length >= MIN_TRANSCRIPT_CHARS) return trimmed;
    }
    throw requestError('transcript missing and none stored for this video');
  };

  /** Only the axes the viewer actually rated; null when there are none. */
  const userScoresFor = (videoId) => {
    const row = store.getFeedback(videoId);
    if (!row) return null;
    const scores = {};
    if (row.userInsight != null) scores.insight = row.userInsight;
    if (row.userDepth != null) scores.depth = row.userDepth;
    if (row.userCraft != null) scores.craft = row.userCraft;
    if (row.userNovelty != null) scores.novelty = row.userNovelty;
    return Object.keys(scores).length ? scores : null;
  };

  const payloadFor = (row, cached) =>
    gradePayload(row, { cached, userScores: userScoresFor(row.videoId) });

  // ---------- grading ------------------------------------------------------

  const runGrade = (meta, priority, deadline, contentHash) => gradeLimiter.run(() => strictRetry({
    run: (strict) => providers.runLLM(
      // Fresh nonce per attempt: a retry must not reuse a fence the previous
      // reply may have echoed.
      buildPrompt({ ...meta, nonce: makeNonce() }, strict),
      {
        task: 'grade',
        schema: GRADE_SCHEMA,
        timeoutMs: remainingAttemptTimeout(deadline, {
          maxMs: GRADE_TIMEOUT_MS,
          headroomMs: GRADE_FINALIZE_HEADROOM_MS,
          label: `grade ${meta.videoId}`,
        }),
      },
    ),
    parse: parseGrade,
    label: `grade ${meta.videoId}`,
    log,
  }), { priority, key: `grade:${meta.videoId}:${contentHash}` });

  const gradeVideo = async ({
    videoId, title, channel, durationSec, transcript, segments, priority, deadline,
  }) => {
    const existing = store.getGrade(videoId);
    const content = resolveTranscript(transcript, existing);
    const safeTitle = title ?? existing?.title ?? null;
    const safeChannel = channel ?? existing?.channel ?? null;
    // Preserve known duration when a later stored-transcript request omits it,
    // but let new explicit/segment evidence replace it and invalidate the hash.
    const duration = resolveDuration({ durationSec, segments })
      ?? resolveDuration({ durationSec: existing?.durationSec });
    const contentHash = gradeContentHash({
      transcriptText: content.normalizedText,
      transcriptWords: content.originalWords,
      title: safeTitle,
      channel: safeChannel,
      durationSec: duration,
    });
    const currentContent = {
      transcript: content.normalizedText,
      transcriptWords: content.originalWords,
      title: safeTitle,
      channel: safeChannel,
      durationSec: duration,
    };
    if (isCurrentGrade(existing, currentContent)) return payloadFor(existing, true);
    const inflightKey = `${videoId}:${contentHash}`;
    if (inflightGrades.has(inflightKey)) {
      if (priority === 'interactive') gradeLimiter.promote(`grade:${inflightKey}`);
      return inflightGrades.get(inflightKey);
    }
    const promise = (async () => {
      // The window counts NEW VIDEOS GRADED, so the slot is taken only once the
      // request is about to reach the model: a request rejected for a missing
      // transcript must not eat a five-minute budget it never spent.
      const budget = newGradeWindow.take();
      if (!budget.ok)
        throw Object.assign(
          requestError('too many new videos graded recently', 429),
          { retryAfter: budget.retryAfter },
        );
      const startedAt = Date.now();
      log(`grading ${videoId}${titleForLog(safeTitle)} (${content.originalWords} words, `
        + `${duration ? `${Math.round(duration)}s` : 'duration unknown'})`);
      let graded;
      try {
        graded = await runGrade({
          videoId,
          title: safeTitle,
          channel: safeChannel,
          durationSec: duration,
          transcriptText: content.promptText,
          transcriptWords: content.originalWords,
          profile: profile.read(),
          interests: profile.interests(),
        }, priority, deadline, contentHash);
      } catch (error) {
        // A provider that cannot even be reached (missing binary, missing key)
        // spent nothing, so the slot goes back: a misconfigured bridge must not
        // lock grading out for five minutes once the user fixes the config. A
        // failure from a READY provider may well have cost money and keeps it.
        if (!providers.readiness().ready) budget.release();
        throw error;
      }
      const row = {
        videoId,
        title: safeTitle,
        channel: safeChannel,
        insight: graded.insight,
        depth: graded.depth,
        craft: graded.craft,
        novelty: graded.novelty,
        iq: graded.iq,
        listenable: graded.listenable ? 1 : 0,
        glance: graded.glance,
        tldr: graded.tldr,
        lang: graded.lang || null,
        model: settings.modelLabel(),
        transcript: content.normalizedText,
        transcriptWords: content.originalWords,
        transcriptVersion: TRANSCRIPT_VERSION,
        gradeVersion: GRADE_VERSION,
        contentHash,
        durationSec: duration,
        confidence: graded.confidence,
        gradedAt: new Date().toISOString(),
      };
      store.putGrade(row);
      log(`graded ${videoId}: iq ${graded.iq} `
        + `(${graded.insight}/${graded.depth}/${graded.craft}/${graded.novelty}) `
        + `in ${Math.round((Date.now() - startedAt) / 1000)}s`);
      return payloadFor(row, false);
    })();

    inflightGrades.set(inflightKey, promise);
    try { return await promise; }
    finally { inflightGrades.delete(inflightKey); }
  };

  // ---------- fact-check ---------------------------------------------------

  const factcheckVideo = async ({ videoId, deadline }) => {
    const cached = factcheckPayload(store.getFactcheck(videoId));
    if (cached) return cached;
    if (inflightFactchecks.has(videoId)) return inflightFactchecks.get(videoId);

    const promise = (async () => {
      const row = store.getGrade(videoId);
      const content = resolveTranscript(null, row);
      const startedAt = Date.now();
      log(`fact-checking ${videoId}${titleForLog(row?.title)} (${content.originalWords} words)`);
      const checked = await factcheckLimiter.run(() => strictRetry({
        run: (strict) => providers.runLLM(
          buildFactcheckPrompt({
            title: row?.title ?? null,
            channel: row?.channel ?? null,
            transcriptText: content.promptText,
            nonce: makeNonce(),
          }, strict),
          {
            task: 'factcheck',
            schema: FACTCHECK_SCHEMA,
            timeoutMs: remainingAttemptTimeout(deadline, {
              maxMs: FACTCHECK_TIMEOUT_MS,
              headroomMs: FACTCHECK_FINALIZE_HEADROOM_MS,
              label: `fact-check ${videoId}`,
            }),
          },
        ),
        parse: parseFactcheck,
        label: `fact-check ${videoId}`,
        log,
      }), { priority: 'interactive', key: `factcheck:${videoId}` });
      const checkedAt = new Date().toISOString();
      const model = settings.modelLabel();
      store.putFactcheck(videoId, JSON.stringify(checked), model, checkedAt, FACTCHECK_VERSION);
      log(`fact-checked ${videoId}: trust ${checked.trust}, ${checked.issues.length} issues `
        + `in ${Math.round((Date.now() - startedAt) / 1000)}s`);
      return { videoId, ...checked, model, checkedAt, cached: false };
    })();

    inflightFactchecks.set(videoId, promise);
    try { return await promise; }
    finally { inflightFactchecks.delete(videoId); }
  };

  // ---------- HTTP ---------------------------------------------------------

  const readBody = async (req) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES)
      throw requestError('body too large', 413);
    const decoder = new StringDecoder('utf8');
    let text = '';
    let bytes = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > MAX_BODY_BYTES) throw requestError('body too large', 413);
      text += decoder.write(buffer);
    }
    text += decoder.end();
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw requestError('invalid JSON'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw requestError('JSON body must be an object');
    return parsed;
  };

  const send = (res, status, body, origin) => {
    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    if (origin) headers['Access-Control-Allow-Origin'] = origin;
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, headers);
    res.end(body === null ? '' : JSON.stringify(body));
  };

  const sendPreflight = (res, origin) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(204, {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      ...(origin ? { 'Access-Control-Allow-Origin': origin } : {}),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-FeedIQ-Token',
      'Access-Control-Max-Age': '600',
      // Never Access-Control-Allow-Private-Network: loopback is PNA-exempt and
      // blessing public->local would be a gift to any web page.
    });
    res.end();
  };

  const server = createServer(async (req, res) => {
    let origin = null;
    try {
      // Host must name the port we are actually listening on: a DNS-rebinding
      // page reaching 127.0.0.1 carries a foreign Host header.
      const listeningPort = server.address()?.port ?? port;
      const hostHeader = String(req.headers.host || '').toLowerCase();
      if (hostHeader !== `127.0.0.1:${listeningPort}` && hostHeader !== `localhost:${listeningPort}`)
        return send(res, 403, { error: 'host forbidden' }, null);

      const requestOrigin = req.headers.origin;
      if (requestOrigin != null) {
        if (!isAllowedOrigin(requestOrigin, allowExtensionOrigins))
          return send(res, 403, { error: 'origin forbidden' }, null);
        origin = requestOrigin;
      }

      if (req.method === 'OPTIONS') return sendPreflight(res, origin);

      let url;
      try { url = new URL(req.url || '/', `http://127.0.0.1:${listeningPort}`); }
      catch { return send(res, 400, { error: 'malformed URL' }, origin); }
      const route = url.pathname;

      if (req.method === 'POST'
        && !String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
        return send(res, 415, { error: 'Content-Type must be application/json' }, origin);

      const paired = safeEqual(String(req.headers['x-feediq-token'] || ''), token);

      if (req.method === 'GET' && route === '/health') {
        if (!paired) return send(res, 200, { ok: true, version: VERSION, paired: false }, origin);
        const readiness = providers.readiness();
        return send(res, 200, {
          ok: true,
          version: VERSION,
          paired: true,
          provider: readiness.provider,
          model: settings.modelLabel(),
          providerReady: readiness.ready,
          ...(readiness.ready ? {} : { reason: readiness.reason || 'provider not ready' }),
          // Wrap the predicate: Array#filter's index argument must not become
          // isCurrentGrade's optional current-content argument.
          gradedCount: store.gradeMarkers().filter((row) => isCurrentGrade(row)).length,
        }, origin);
      }

      if (!paired)
        return send(res, 401, { error: 'missing or invalid X-FeedIQ-Token' }, origin);

      if (req.method === 'POST' && route === '/grades') {
        const body = await readBody(req);
        if (!Array.isArray(body.ids)) throw requestError('ids must be an array');
        if (body.ids.length > MAX_IDS) throw requestError(`at most ${MAX_IDS} ids`);
        const grades = {};
        for (const id of body.ids) {
          requireVideoId(id);
          const row = store.getGrade(id);
          grades[id] = {
            grade: isCurrentGrade(row) ? payloadFor(row, true) : null,
            transcriptAvailable: hasCurrentTranscript(row),
          };
        }
        return send(res, 200, { grades }, origin);
      }

      if (req.method === 'POST' && route === '/grade') {
        const deadline = Date.now() + GRADE_REQUEST_BUDGET_MS;
        const body = await readBody(req);
        requireVideoId(body.videoId);
        if (body.priority != null && !['interactive', 'background'].includes(body.priority))
          throw requestError('priority must be interactive or background');
        const durationSec = body.durationSec == null ? null : Number(body.durationSec);
        if (durationSec != null
          && (!Number.isFinite(durationSec) || durationSec < 0 || durationSec > 7 * 86400))
          throw requestError('bad durationSec');
        const segments = body.transcript && typeof body.transcript === 'object'
          ? validateSegments(body.transcript.segments)
          : null;
        return send(res, 200, await gradeVideo({
          videoId: body.videoId,
          title: optionalText(body.title, 'title', 500),
          channel: optionalText(body.channel, 'channel', 300),
          durationSec,
          transcript: body.transcript,
          segments,
          priority: body.priority || 'background',
          deadline,
        }), origin);
      }

      if (req.method === 'GET' && route === '/transcript') {
        const videoId = requireVideoId(url.searchParams.get('v') || '');
        const row = store.getGrade(videoId);
        if (!hasCurrentTranscript(row))
          return send(res, 404, { error: 'no transcript stored' }, origin);
        return send(res, 200, { text: row.transcript }, origin);
      }

      if (req.method === 'POST' && route === '/rate') {
        const body = await readBody(req);
        requireVideoId(body.videoId);
        const patch = {};
        for (const axis of AXES) {
          if (body[axis] == null) continue;
          if (!Number.isInteger(body[axis]) || body[axis] < 1 || body[axis] > 10)
            throw requestError(`${axis} must be an integer from 1 to 10`);
          patch[axis] = body[axis];
        }
        if (body.comment != null && typeof body.comment !== 'string')
          throw requestError('comment must be a string');
        if (!Object.keys(patch).length && !body.comment)
          throw requestError('nothing to rate: send at least one axis or a comment');
        const grade = store.getGrade(body.videoId);
        if (!isCurrentGrade(grade)) return send(res, 404, { error: 'not graded yet' }, origin);
        const identityFields = ['gradeVersion', 'transcriptVersion', 'contentHash'];
        const hasIdentity = identityFields.some((field) => Object.hasOwn(body, field));
        let historyIdentity = null;
        if (hasIdentity) {
          if (!identityFields.every((field) => Object.hasOwn(body, field)))
            throw requestError('grade identity needs gradeVersion, transcriptVersion and contentHash');
          if (!Number.isInteger(body.gradeVersion) || body.gradeVersion < 1)
            throw requestError('gradeVersion must be a positive integer');
          if (!Number.isInteger(body.transcriptVersion) || body.transcriptVersion < 1)
            throw requestError('transcriptVersion must be a positive integer');
          if (!/^[0-9a-f]{64}$/.test(body.contentHash))
            throw requestError('contentHash must be a SHA-256 hex string');
          historyIdentity = {
            gradeVersion: body.gradeVersion,
            transcriptVersion: body.transcriptVersion,
            contentHash: body.contentHash,
            identityMatched: body.gradeVersion === grade.gradeVersion
              && body.transcriptVersion === grade.transcriptVersion
              && body.contentHash === grade.contentHash,
          };
        }
        const previous = store.getFeedback(body.videoId);
        const comment = String(body.comment || '').trim().slice(0, 2000)
          || (previous?.comment ?? null);
        store.putFeedback({
          videoId: body.videoId,
          userInsight: patch.insight ?? previous?.userInsight ?? null,
          userDepth: patch.depth ?? previous?.userDepth ?? null,
          userCraft: patch.craft ?? previous?.userCraft ?? null,
          userNovelty: patch.novelty ?? previous?.userNovelty ?? null,
          modelInsight: grade.insight,
          modelDepth: grade.depth,
          modelCraft: grade.craft,
          modelNovelty: grade.novelty,
          title: grade.title,
          channel: grade.channel,
          tldr: grade.tldr,
          comment,
          gradeVersion: grade.gradeVersion,
          transcriptVersion: grade.transcriptVersion,
          contentHash: grade.contentHash,
          ratedAt: new Date().toISOString(),
        }, historyIdentity);
        const userScores = userScoresFor(body.videoId);
        log(`rated ${body.videoId}: ${JSON.stringify(userScores)}`);
        profile.maybeRefine();
        return send(res, 200, { ok: true, userScores }, origin);
      }

      if (req.method === 'POST' && route === '/interest') {
        const body = await readBody(req);
        requireVideoId(body.videoId);
        store.putInterest(
          body.videoId,
          optionalText(body.title, 'title', 500),
          new Date().toISOString(),
        );
        log(`interest ${body.videoId}${titleForLog(body.title)}`);
        return send(res, 200, { ok: true }, origin);
      }

      if (req.method === 'POST' && route === '/factcheck') {
        const deadline = Date.now() + FACTCHECK_REQUEST_BUDGET_MS;
        const body = await readBody(req);
        requireVideoId(body.videoId);
        // A watch panel opening asks "is there one already?" — it must never
        // start a model run, and it must answer the same whether the browser
        // was restarted or not. Answered before the provider check, because a
        // stored result stays readable after you switch to a provider that
        // cannot produce new ones.
        if (body.cacheOnly === true) {
          const stored = factcheckPayload(store.getFactcheck(body.videoId));
          return send(res, 200, stored || { cached: false }, origin);
        }
        if (!settings.isCliProvider())
          return send(res, 409, {
            error: 'fact-check needs a CLI provider (Codex or Claude Code)',
          }, origin);
        return send(res, 200, await factcheckVideo({ videoId: body.videoId, deadline }), origin);
      }

      if (req.method === 'GET' && route === '/settings')
        return send(res, 200, settings.payload(), origin);

      if (req.method === 'POST' && route === '/settings')
        return send(res, 200, settings.patch(await readBody(req)), origin);

      return send(res, 404, { error: 'unknown route' }, origin);
    } catch (error) {
      const status = error?.status || 500;
      // Error bodies are redacted too: a provider failure can echo a key.
      const message = redactSecrets(error?.message || 'internal error');
      if (status >= 500) log('ERROR', req.method, req.url, message);
      else log('WARN', req.method, req.url, `${status} ${message}`);
      return send(res, status, {
        error: message,
        ...(error?.retryAfter ? { retryAfter: error.retryAfter } : {}),
      }, origin);
    }
  });

  // Hand-rolled because the request never reached the handler; it still carries
  // the same blanket headers as every other response.
  const CLIENT_ERROR_RESPONSE = 'HTTP/1.1 400 Bad Request\r\n'
    + 'Connection: close\r\n'
    + 'Content-Length: 0\r\n'
    + 'X-Content-Type-Options: nosniff\r\n'
    + 'Cache-Control: no-store\r\n\r\n';

  server.on('clientError', (error, socket) => {
    if (socket.writable) socket.end(CLIENT_ERROR_RESPONSE);
    log(`client error: ${redactSecrets(error.message)}`);
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      if (error.code === 'EADDRINUSE')
        reject(new Error(`port ${port} is already in use — another FeedIQ bridge is `
          + 'probably running (the installed LaunchAgent com.feediq.bridge)'));
      else reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const actualPort = server.address()?.port ?? port;
  log(`bridge on http://127.0.0.1:${actualPort} | data ${dataDir} | `
    + `provider ${settings.modelLabel()}`);
  // The token banner is the ONE place a secret is printed, so it goes only to
  // an interactive terminal: under launchd both stdout and stderr are redirected
  // to a file, and bridge.log must never hold key material. The installer reads
  // the token from the 0600 `pairing-token` file instead, and so can the user.
  // FEEDIQ_LOG_CONSOLE=0 silences the console entirely (tests, LaunchAgent).
  if (tokenCreated) {
    if (process.env.FEEDIQ_LOG_CONSOLE !== '0' && process.stderr.isTTY && process.stdout.isTTY) {
      process.stderr.write('\nPairing token (paste it into the FeedIQ options page):\n'
        + `  ${token}\n\n`);
    } else {
      // Not a terminal: name the file, never the value.
      log(`pairing token written to ${path.join(dataDir, 'pairing-token')} (mode 0600)`);
    }
  }

  let closed = false;
  return {
    server,
    port: actualPort,
    dataDir,
    token,
    async close() {
      if (closed) return;
      closed = true;
      profile.stop();
      providers.shutdown();
      await new Promise((resolve) => { server.close(() => resolve()); });
      server.closeAllConnections?.();
      store.close();
      keys.dispose();
      unregisterToken();
    },
  };
}

// Only the direct-run path starts a server; importing this module must have no
// side effects (tests bring up their own instance on a temp directory).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const instance = await start({
      port: args.port,
      dataDir: args.dataDir,
      allowExtensionOrigins: args.allowExtensionOrigins,
    });
    const shutdown = () => {
      instance.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    console.error(`feediq bridge failed to start: ${redactSecrets(error?.message || error)}`);
    process.exit(1);
  }
}
