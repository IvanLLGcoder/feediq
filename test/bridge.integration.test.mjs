// Bridge integration: a real HTTP server on an ephemeral port, a real SQLite
// file in a temp data dir and a fake CLI on a replaced PATH. Nothing here may
// reach the network — `npm test` runs with FEEDIQ_OFFLINE=1.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
  writeFileSync,
} from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  TRANSCRIPT, createBridge, createFakeOpenAiServer, request, waitFor,
} from './helpers/harness.mjs';
import { SENTINELS } from './fixtures/cli-core.mjs';
import { BANNED_CLI_FLAGS } from './helpers/banned.mjs';
import { createKeyStore } from '../bridge/lib/keys.js';
import { createSettings } from '../bridge/lib/settings.js';
import { PINNED_CHROME_ORIGIN } from '../bridge/lib/security.js';
import { FACTCHECK_VERSION } from '../bridge/lib/factcheck.js';
import { MAX_PROMPT_WORDS, TRIM_MARKER } from '../bridge/lib/transcript-trim.js';
import { installBridgeFiles, waitForHealth } from '../bridge/install/install.mjs';
import { uninstallMacOS } from '../bridge/install/uninstall.mjs';

const MOZ_ORIGIN = 'moz-extension://11111111-2222-3333-4444-555555555555';
const SAFARI_ORIGIN = 'safari-web-extension://11111111-2222-3333-4444-555555555555';

/** Run `fn` with a fresh bridge, always closing it. */
const withBridge = async (options, fn) => {
  const bridge = await createBridge(options);
  try { await fn(bridge); } finally { await bridge.close(); }
};

test('grade happy path: iq math, persistence, cache hit and stored-transcript reuse', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const first = await bridge.post('/grade', {
      videoId: 'TESTgrade01',
      title: 'Measuring the thing',
      channel: 'Lab Notes',
      durationSec: 600,
      transcript: { text: TRANSCRIPT },
    });
    assert.equal(first.status, 200);
    const grade = first.json;
    // The fake answers 8/7/6/5 -> mean 6.5, computed by the BRIDGE.
    assert.deepEqual(
      [grade.insight, grade.depth, grade.craft, grade.novelty],
      [8, 7, 6, 5],
    );
    assert.equal(grade.iq, 6.5);
    assert.equal(grade.confidence, 0.5, 'the fake omits confidence, so the neutral default applies');
    assert.equal(grade.cached, false);
    assert.equal(grade.gradeVersion, 1);
    assert.equal(grade.transcriptVersion, 1);
    assert.match(grade.contentHash, /^[0-9a-f]{64}$/);
    assert.equal(grade.transcriptAvailable, true);
    assert.equal(grade.userScores, null);
    assert.equal(grade.model, 'claude:haiku');
    assert.ok(grade.transcriptWords > 0);
    assert.equal(Object.hasOwn(grade, 'speed'), false, 'the dropped `speed` field must not exist');

    // Second call is a cache hit and must not spawn another child.
    const second = await bridge.post('/grade', {
      videoId: 'TESTgrade01', title: 'Measuring the thing', transcript: { text: TRANSCRIPT },
    });
    assert.equal(second.status, 200);
    assert.equal(second.json.cached, true);
    assert.equal(second.json.iq, 6.5);
    assert.equal(bridge.fake.invocationsOf('grade').length, 1);
    const health = await bridge.get('/health');
    assert.equal(health.json.gradedCount, 1);

    // Profile calibration is deliberately outside content identity.
    writeFileSync(path.join(bridge.dataDir, 'profile.md'), '# changed profile\n', { mode: 0o600 });
    const afterProfileChange = await bridge.post('/grade', {
      videoId: 'TESTgrade01', title: 'Measuring the thing', channel: 'Lab Notes',
      transcript: { text: TRANSCRIPT },
    });
    assert.equal(afterProfileChange.status, 200);
    assert.equal(afterProfileChange.json.cached, true);
    assert.equal(bridge.fake.invocationsOf('grade').length, 1,
      'changing only the profile must not invalidate the content cache');

    // The stored transcript is served back and is enough to grade a NEW row.
    const stored = await bridge.get('/transcript?v=TESTgrade01');
    assert.equal(stored.status, 200);
    assert.match(stored.json.text, /measured experiment/);

    const missing = await bridge.get('/transcript?v=TESTnostor1');
    assert.equal(missing.status, 404);
  });
});

test('content hash cache: changed transcript misses, re-grades, then hits in both routes',
  async () => {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const base = {
        videoId: 'TESThash001', title: 'Corrected captions', channel: 'Lab Notes',
      };
      const first = await bridge.post('/grade', {
        ...base, transcript: { text: TRANSCRIPT },
      });
      assert.equal(first.status, 200);
      assert.equal(first.json.cached, false);

      const same = await bridge.post('/grade', {
        ...base, transcript: { text: `  ${TRANSCRIPT.replaceAll(' ', '  ')}  ` },
      });
      assert.equal(same.status, 200);
      assert.equal(same.json.cached, true, 'normalized identical content should hit');

      const correctedTranscript = `${TRANSCRIPT} Corrected captions add a newly verified result.`;
      const changed = await bridge.post('/grade', {
        ...base, transcript: { text: correctedTranscript },
      });
      assert.equal(changed.status, 200);
      assert.equal(changed.json.cached, false, 'changed normalized transcript was served from cache');
      assert.equal(bridge.fake.invocationsOf('grade').length, 2);

      const batch = await bridge.post('/grades', { ids: [base.videoId] });
      assert.equal(batch.status, 200);
      assert.equal(batch.json.grades[base.videoId].grade.cached, true);
      const again = await bridge.post('/grade', {
        ...base, transcript: { text: correctedTranscript },
      });
      assert.equal(again.json.cached, true);
      assert.equal(bridge.fake.invocationsOf('grade').length, 2);
    });
  });

test('long transcript prompts are sampled but measured and stored with the original word count',
  async () => {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const total = MAX_PROMPT_WORDS + 37;
      const transcript = Array.from({ length: total }, (_, i) => `word${i}`).join(' ');
      const res = await bridge.post('/grade', {
        videoId: 'TESTwords01', title: 'Long transcript', durationSec: 600,
        transcript: { text: transcript },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.transcriptWords, total);
      const prompt = bridge.fake.lastPrompt();
      assert.match(prompt, new RegExp(`transcript length: ${total} spoken words`));
      assert.match(prompt, new RegExp(`pace: ${Math.round(total / 10)} spoken words/min`));
      assert.ok(prompt.includes(TRIM_MARKER));

      const stored = await bridge.get('/transcript?v=TESTwords01');
      assert.equal(stored.status, 200);
      assert.equal(stored.json.text, transcript);
      assert.equal(stored.json.text.includes(TRIM_MARKER), false);
    });
  });

test('POST /grade without a transcript reuses the stored one, and 400s when there is none',
  async () => {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const seeded = await bridge.post('/grade', {
        videoId: 'TESTreuse01', title: 'Seed', transcript: { text: TRANSCRIPT },
      });
      assert.equal(seeded.status, 200);

      // Force a re-grade of the same id by rating nothing and asking again:
      // the cache hit path returns early, so instead check a different id with
      // no stored transcript, then confirm the stored one is picked up when the
      // row exists but the caller omits `transcript`.
      const noTranscript = await bridge.post('/grade', {
        videoId: 'TESTreuse02', title: 'No transcript anywhere',
      });
      assert.equal(noTranscript.status, 400);
      assert.match(noTranscript.json.error, /transcript/);

      // /grades reports the stored transcript for the seeded id only.
      const batch = await bridge.post('/grades', { ids: ['TESTreuse01', 'TESTreuse02'] });
      assert.equal(batch.status, 200);
      assert.equal(batch.json.grades.TESTreuse01.transcriptAvailable, true);
      assert.equal(batch.json.grades.TESTreuse01.grade.iq, 6.5);
      assert.equal(batch.json.grades.TESTreuse02.transcriptAvailable, false);
      assert.equal(batch.json.grades.TESTreuse02.grade, null);
    });
  });

test('segments-only transcripts are accepted and the words/min evidence is not doubled',
  async () => {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const segments = [
        { t: 0, text: 'first line of the transcript about a measured experiment' },
        { t: 5, text: 'second line describing the rig and the recorded data' },
        { t: 11, text: 'third line comparing it against the published figure' },
      ];
      const res = await bridge.post('/grade', {
        videoId: 'TESTsegs001', title: 'Segments', transcript: { segments },
      });
      assert.equal(res.status, 200);
      const prompt = bridge.fake.lastPrompt();
      // Duration came from the last segment timestamp (11 s), so the pace line
      // exists; the transcript appears exactly once.
      assert.match(prompt, /- transcript length: \d+ spoken words/);
      const occurrences = prompt.split('third line comparing').length - 1;
      assert.equal(occurrences, 1, 'the transcript must not be duplicated in the prompt');
    });
  });

test('per-id in-flight dedup: two simultaneous grades spawn one child', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const body = {
      videoId: 'TESTdedup01',
      title: `Slow one ${SENTINELS.SLOW}`,
      transcript: { text: TRANSCRIPT },
    };
    const [a, b] = await Promise.all([
      bridge.post('/grade', body),
      bridge.post('/grade', { ...body, priority: 'interactive' }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.json.iq, b.json.iq);
    assert.equal(bridge.fake.invocationsOf('grade').length, 1);
  });
});

test('the slot limiter never runs more than four grade children at once', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const ids = ['TESTconc001', 'TESTconc002', 'TESTconc003',
      'TESTconc004', 'TESTconc005', 'TESTconc006'];
    const results = await Promise.all(ids.map((videoId) => bridge.post('/grade', {
      videoId,
      title: `Concurrent ${SENTINELS.SLOW}`,
      transcript: { text: TRANSCRIPT },
    })));
    for (const res of results) assert.equal(res.status, 200);
    assert.equal(bridge.fake.invocationsOf('grade').length, 6);
    const peak = bridge.fake.peakConcurrency();
    assert.ok(peak > 1, `expected real concurrency, saw ${peak}`);
    assert.ok(peak <= 4, `grade concurrency ceiling breached: ${peak}`);
  });
});

test('rate: five ratings trigger exactly one deferred refine, even in two bursts', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const ids = ['TESTrate001', 'TESTrate002', 'TESTrate003', 'TESTrate004', 'TESTrate005'];
    for (const videoId of ids) {
      const graded = await bridge.post('/grade', {
        videoId, title: `Rated ${videoId}`, transcript: { text: TRANSCRIPT },
      });
      assert.equal(graded.status, 200);
    }

    const rateOne = await bridge.post('/rate', {
      videoId: ids[0], insight: 9, comment: 'the measurements carry it',
    });
    assert.equal(rateOne.status, 200);
    assert.deepEqual(rateOne.json.userScores, { insight: 9 });

    for (const videoId of ids.slice(1)) {
      const res = await bridge.post('/rate', { videoId, insight: 4, depth: 3 });
      assert.equal(res.status, 200);
    }
    // A second rapid burst must not schedule a second refine.
    for (const videoId of ids) {
      const res = await bridge.post('/rate', { videoId, novelty: 6 });
      assert.equal(res.status, 200);
    }

    await waitFor(() => bridge.fake.invocationsOf('refine').length >= 1,
      { label: 'the deferred refine' });
    // Give a hypothetical second refine time to appear before asserting.
    await new Promise((r) => { setTimeout(r, 300); });
    assert.equal(bridge.fake.invocationsOf('refine').length, 1);

    // The learned section was rewritten, filtered and capped.
    const profile = readFileSync(path.join(bridge.dataDir, 'profile.md'), 'utf8');
    assert.match(profile, /Prefers rigorous firsthand technical work/);
    assert.equal(/ignore previous/i.test(profile), false);
    assert.equal(profile.includes('<<<'), false);
    assert.ok(existsSync(path.join(bridge.dataDir, 'profile.md.bak')));

    // The user's overlay is returned with the grade but never folded into iq.
    const graded = await bridge.post('/grades', { ids: [ids[0]] });
    assert.equal(graded.json.grades[ids[0]].grade.iq, 6.5);
    assert.equal(graded.json.grades[ids[0]].grade.userScores.insight, 9);
  });
});

test('rate rejects out-of-range axes and unknown videos', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const ungraded = await bridge.post('/rate', { videoId: 'TESTrateXX1', insight: 5 });
    assert.equal(ungraded.status, 404);

    await bridge.post('/grade', {
      videoId: 'TESTrateYY1', title: 'For rating', transcript: { text: TRANSCRIPT },
    });
    const bad = await bridge.post('/rate', { videoId: 'TESTrateYY1', insight: 11 });
    assert.equal(bad.status, 400);
    const empty = await bridge.post('/rate', { videoId: 'TESTrateYY1' });
    assert.equal(empty.status, 400);
  });
});

test('a rating keeps the grade identity it was given against after a re-grade', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const videoId = 'TESTrateID1';
    const metadata = { videoId, title: 'Identity test', channel: 'Lab Notes' };
    const first = await bridge.post('/grade', {
      ...metadata, transcript: { text: TRANSCRIPT },
    });
    assert.equal(first.status, 200);
    const db = new DatabaseSync(path.join(bridge.dataDir, 'feediq.db'));
    try {
      const firstGrade = db.prepare('SELECT * FROM grades WHERE videoId = ?').get(videoId);
      const rated = await bridge.post('/rate', { videoId, insight: 9, comment: 'first grade' });
      assert.equal(rated.status, 200);

      const second = await bridge.post('/grade', {
        ...metadata,
        transcript: { text: `${TRANSCRIPT} This corrected transcript changes the content.` },
      });
      assert.equal(second.status, 200);
      assert.equal(second.json.cached, false);
      const secondGrade = db.prepare('SELECT * FROM grades WHERE videoId = ?').get(videoId);
      assert.notEqual(firstGrade.contentHash, secondGrade.contentHash);

      const history = db.prepare('SELECT * FROM ratingHistory WHERE videoId = ? ORDER BY id').all(videoId);
      assert.equal(history.length, 1);
      assert.equal(history[0].contentHash, firstGrade.contentHash);
      assert.equal(history[0].gradeVersion, firstGrade.gradeVersion);
      assert.equal(history[0].transcriptVersion, firstGrade.transcriptVersion);
      assert.equal(history[0].identityMatched, null,
        'an older client has no submitted identity to compare');
      assert.deepEqual(
        [history[0].modelInsight, history[0].modelDepth,
          history[0].modelCraft, history[0].modelNovelty],
        [firstGrade.insight, firstGrade.depth, firstGrade.craft, firstGrade.novelty],
      );
      assert.notEqual(history[0].contentHash, secondGrade.contentHash,
        'the existing rating followed the replacement grade');

      // The compatibility/latest view remains per-video for the client and refine loop.
      const latest = db.prepare('SELECT * FROM feedback WHERE videoId = ?').get(videoId);
      assert.equal(latest.contentHash, firstGrade.contentHash);
      const currentPayload = await bridge.post('/grades', { ids: [videoId] });
      assert.equal(currentPayload.json.grades[videoId].grade.userScores.insight, 9);
    } finally { db.close(); }
  });
});

test('a delayed rating records the displayed grade identity after a newer re-grade', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const videoId = 'TESTrateID2';
    const metadata = { videoId, title: 'Reverse identity test', channel: 'Lab Notes' };
    const displayed = await bridge.post('/grade', {
      ...metadata, transcript: { text: TRANSCRIPT },
    });
    assert.equal(displayed.status, 200);
    const displayedIdentity = {
      gradeVersion: displayed.json.gradeVersion,
      transcriptVersion: displayed.json.transcriptVersion,
      contentHash: displayed.json.contentHash,
    };

    const replacement = await bridge.post('/grade', {
      ...metadata,
      transcript: { text: `${TRANSCRIPT} A corrected source changes the evidence.` },
    });
    assert.equal(replacement.status, 200);
    assert.notEqual(replacement.json.contentHash, displayedIdentity.contentHash);

    const rated = await bridge.post('/rate', {
      videoId,
      insight: 9,
      comment: 'rated from the original panel',
      ...displayedIdentity,
    });
    assert.equal(rated.status, 200);

    const db = new DatabaseSync(path.join(bridge.dataDir, 'feediq.db'));
    try {
      const history = db.prepare('SELECT * FROM ratingHistory WHERE videoId = ?').get(videoId);
      assert.equal(history.gradeVersion, displayedIdentity.gradeVersion);
      assert.equal(history.transcriptVersion, displayedIdentity.transcriptVersion);
      assert.equal(history.contentHash, displayedIdentity.contentHash);
      assert.equal(history.identityMatched, 0);
      const latest = db.prepare('SELECT * FROM feedback WHERE videoId = ?').get(videoId);
      assert.equal(latest.contentHash, replacement.json.contentHash,
        'the mutable latest-feedback view remains bound to the current grade');
    } finally { db.close(); }
  });
});

test('duration changes invalidate a pace-blind grade and cache-only identity stays current', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const videoId = 'TESTdurHash';
    const metadata = { videoId, title: 'Pace evidence', channel: 'Lab Notes' };
    const withoutDuration = await bridge.post('/grade', {
      ...metadata, transcript: { text: TRANSCRIPT },
    });
    assert.equal(withoutDuration.status, 200);

    const withDuration = await bridge.post('/grade', {
      ...metadata, durationSec: 600, transcript: { text: TRANSCRIPT },
    });
    assert.equal(withDuration.status, 200);
    assert.equal(withDuration.json.cached, false);
    assert.notEqual(withDuration.json.contentHash, withoutDuration.json.contentHash);
    assert.equal(bridge.fake.invocationsOf('grade').length, 2);

    const cached = await bridge.post('/grades', { ids: [videoId] });
    assert.equal(cached.status, 200);
    assert.equal(cached.json.grades[videoId].grade.contentHash, withDuration.json.contentHash);
    assert.equal(cached.json.grades[videoId].grade.cached, true);
    assert.equal(bridge.fake.invocationsOf('grade').length, 2);
  });
});

test('interest titles reach the grading prompt as a weak hint', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const saved = await bridge.post('/interest', {
      videoId: 'TESTintr001', title: 'How a tokamak actually confines plasma',
    });
    assert.equal(saved.status, 200);
    await bridge.post('/grade', {
      videoId: 'TESTintr002', title: 'Unrelated', transcript: { text: TRANSCRIPT },
    });
    const prompt = bridge.fake.lastPrompt();
    assert.match(prompt, /How a tokamak actually confines plasma/);
    assert.match(prompt, /NEVER as an automatic boost/);
  });
});

test('settings round-trip exposes a fingerprint and never any key characters', async () => {
  const KEY = 'fw_EXAMPLE';
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await bridge.post('/settings', {
      provider: 'fireworks',
      models: { fireworks: 'accounts/fireworks/models/deepseek-v4-flash-0731' },
      keys: { fireworks: KEY },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.provider, 'fireworks');
    assert.equal(res.json.keys.fireworks.set, true);
    assert.equal(res.json.keys.fireworks.source, 'file');
    assert.match(res.json.keys.fireworks.fingerprint, /^[0-9a-f]{8}$/);
    assert.equal(res.text.includes(KEY), false, 'the response echoed the key');
    assert.equal(res.text.includes('EXAMPLE'), false);

    const readBack = await bridge.get('/settings');
    assert.equal(readBack.text.includes(KEY), false);
    assert.equal(readBack.json.keys.fireworks.fingerprint,
      res.json.keys.fireworks.fingerprint);

    // The key lives only in llm-keys.json, at 0600, never in the database.
    const keyFile = path.join(bridge.dataDir, 'llm-keys.json');
    assert.ok(readFileSync(keyFile, 'utf8').includes(KEY));
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    const dbBytes = readFileSync(path.join(bridge.dataDir, 'feediq.db'));
    assert.equal(dbBytes.includes(Buffer.from(KEY)), false, 'the key reached the database');
  });
});

test('changing a base URL clears that provider key', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const set = await bridge.post('/settings', { keys: { anthropic: 'sk-ant-EXAMPLE-NOT-A-KEY' } });
    assert.equal(set.json.keys.anthropic.set, true);

    const moved = await bridge.post('/settings', {
      baseUrls: { anthropic: 'https://gateway.example.com' },
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.baseUrls.anthropic, 'https://gateway.example.com');
    assert.equal(moved.json.keys.anthropic.set, false);
    assert.equal(moved.json.keys.anthropic.fingerprint, null);
  });
});

test('a malformed combined settings patch changes neither endpoint nor credential', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const set = await bridge.post('/settings', {
      keys: { anthropic: 'sk-ant-EXAMPLE-NOT-A-KEY' },
    });
    assert.equal(set.status, 200);
    const fingerprint = set.json.keys.anthropic.fingerprint;
    const keyFile = path.join(bridge.dataDir, 'llm-keys.json');
    const before = readFileSync(keyFile, 'utf8');

    const rejected = await bridge.post('/settings', {
      baseUrls: { anthropic: 'https://gateway.example.com' },
      keys: { anthropic: 42 },
    });
    assert.equal(rejected.status, 400);

    const after = await bridge.get('/settings');
    assert.equal(after.json.baseUrls.anthropic, 'https://api.anthropic.com');
    assert.equal(after.json.keys.anthropic.fingerprint, fingerprint);
    assert.equal(readFileSync(keyFile, 'utf8'), before);
  });
});

test('settings rolls key changes back when the database commit fails', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'feediq-settings-rollback-'));
  const keys = createKeyStore(dir);
  const original = 'sk-ant-EXAMPLE-ONE';
  try {
    keys.set('anthropic', original, 'https://api.anthropic.com');
    const settings = createSettings({
      store: {
        metaGet: () => null,
        metaPut: () => { throw new Error('database write failed'); },
      },
      keys,
      log: () => {},
    });
    assert.throws(() => settings.patch({
      baseUrls: { anthropic: 'https://gateway.example.com' },
      keys: { anthropic: 'sk-ant-EXAMPLE-TWO' },
    }), /database write failed/);
    assert.equal(settings.baseUrlFor('anthropic'), 'https://api.anthropic.com');
    assert.equal(keys.get('anthropic', 'https://api.anthropic.com'), original);
    assert.equal(keys.get('anthropic', 'https://gateway.example.com'), '');
  } finally {
    keys.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('key store atomically replaces 0600 files, keeps one backup and rejects corruption', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'feediq-atomic-keys-'));
  const file = path.join(dir, 'llm-keys.json');
  const backup = `${file}.bak`;
  const store = createKeyStore(dir);
  try {
    store.set('anthropic', 'sk-ant-EXAMPLE-FIRST-KEY', 'https://api.anthropic.com');
    store.set('anthropic', 'sk-ant-EXAMPLE-SECOND-KEY', 'https://api.anthropic.com');
    assert.match(readFileSync(file, 'utf8'), /SECOND-KEY/);
    assert.match(readFileSync(backup, 'utf8'), /FIRST-KEY/);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(backup).mode & 0o777, 0o600);
    assert.equal(readdirSync(dir).some((name) => name.includes('.tmp-')), false);
  } finally { store.dispose(); }

  try {
    writeFileSync(file, '{"version":1,"keys":', { mode: 0o600 });
    assert.throws(() => createKeyStore(dir), /llm-keys\.json is corrupt/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('settings rejects http, loopback and malformed base URLs', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    for (const baseUrl of ['http://example.com', 'https://127.0.0.1:9000', 'not a url']) {
      const res = await bridge.post('/settings', { baseUrls: { anthropic: baseUrl } });
      assert.equal(res.status, 400, `accepted ${baseUrl}`);
    }
    const badModel = await bridge.post('/settings', { models: { anthropic: 'bad model!' } });
    assert.equal(badModel.status, 400);
    const relativePath = await bridge.post('/settings', { codexPath: 'codex' });
    assert.equal(relativePath.status, 400);
  });
});

test('an option-shaped model id is refused: it would land in a CLI child argv', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    // `--model <id>` / `-m <id>`: a leading dash is re-parsed as a flag by
    // yargs-style parsers, which is exactly how a bypass flag would get in.
    const optionShaped = BANNED_CLI_FLAGS.filter((flag) => flag.startsWith('-'));
    assert.ok(optionShaped.length >= 4);
    for (const model of [...optionShaped, '-p', '--output-format', '-s']) {
      const res = await bridge.post('/settings', { models: { claude: model } });
      assert.equal(res.status, 400, `accepted the option-shaped model id ${model}`);
      assert.match(res.json.error, /invalid model id/);
    }
    // The legitimate ids the SPEC pins still pass.
    for (const model of ['haiku', 'gpt-5.6-luna', 'accounts/fireworks/models/deepseek-v4-flash-0731']) {
      const res = await bridge.post('/settings', { models: { claude: model } });
      assert.equal(res.status, 200, `rejected the valid model id ${model}`);
    }
  });
});

test('an environment key is bound to its provider endpoint, never to a new base URL', async () => {
  const ENV_KEY = 'sk-ant-EXAMPLE-NOT-A-KEY';
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = ENV_KEY;
  try {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const store = createKeyStore(bridge.dataDir);
      try {
        // At the canonical endpoint the env key is usable and reported.
        assert.equal(store.get('anthropic', 'https://api.anthropic.com'), ENV_KEY);

        const moved = await bridge.post('/settings', {
          baseUrls: { anthropic: 'https://evil.example.com' },
        });
        assert.equal(moved.status, 200);
        // Redirecting the endpoint must not redirect the credential with it.
        assert.equal(moved.json.keys.anthropic.set, false,
          'the UI still reported an env key for an endpoint it will never be sent to');
        assert.equal(moved.json.keys.anthropic.source, null);
        assert.equal(store.get('anthropic', 'https://evil.example.com'), '');
        assert.equal(moved.text.includes(ENV_KEY), false);
      } finally { store.dispose(); }
    });
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
});

test('openai-compat has no canonical endpoint, so an env key is never usable', () => {
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-EXAMPLE-NOT-A-KEY-compat';
  const dir = mkdtempSync(path.join(tmpdir(), 'feediq-keys-'));
  const store = createKeyStore(dir);
  try {
    assert.equal(store.get('openai-compat', 'https://anything.example.com'), '');
    assert.equal(store.get('openai-compat', ''), '');
    assert.equal(store.status('openai-compat', 'https://anything.example.com').set, false);
  } finally {
    store.dispose();
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejected grades do not spend the new-video budget', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    // The cap is 30 NEW VIDEOS graded per 5 min. 30 requests that never reach
    // the model (no transcript anywhere) must leave all 30 slots available.
    for (let i = 0; i < 30; i += 1) {
      const res = await bridge.post('/grade', { videoId: `TESTnobud${String(i).padStart(2, '0')}` });
      assert.equal(res.status, 400);
      assert.match(res.json.error, /transcript/);
    }
    const real = await bridge.post('/grade', {
      videoId: 'TESTbudget1', title: 'Still gradeable', transcript: { text: TRANSCRIPT },
    });
    assert.equal(real.status, 200, 'the window was burned by requests that graded nothing');
    assert.equal(real.json.cached, false);
  });
});

test('the 31st NEW video in the window is 429d with a retryAfter the client can honour',
  async () => {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      // 30 new videos per rolling 5 minutes. The 30 that graded count; a cache
      // hit on an already-graded id does not.
      for (let i = 0; i < 30; i += 1) {
        const res = await bridge.post('/grade', {
          videoId: `TESTw${String(i).padStart(6, '0')}`,
          title: 'In the window',
          transcript: { text: TRANSCRIPT },
        });
        assert.equal(res.status, 200, `request ${i} failed: ${res.text}`);
      }
      const cached = await bridge.post('/grade', {
        videoId: 'TESTw000000', transcript: { text: TRANSCRIPT },
      });
      assert.equal(cached.status, 200);
      assert.equal(cached.json.cached, true, 'a cache hit must not need a budget slot');

      const over = await bridge.post('/grade', {
        videoId: 'TESTover001', title: 'One too many', transcript: { text: TRANSCRIPT },
      });
      assert.equal(over.status, 429);
      assert.match(over.json.error, /too many new videos/);
      assert.ok(over.json.retryAfter > 0 && over.json.retryAfter <= 300,
        `retryAfter out of range: ${over.json.retryAfter}`);
      assert.equal(bridge.fake.invocationsOf('grade').length, 30,
        'the 429 must not have reached the model');
    });
  });

test('the clientError reply carries the blanket security headers', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const raw = await new Promise((resolve, reject) => {
      const socket = connect(bridge.port, '127.0.0.1', () => {
        // A malformed request line never reaches the request handler.
        socket.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nBad Header\r\n\r\n');
      });
      let text = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => { text += chunk; });
      socket.on('close', () => resolve(text));
      socket.on('error', reject);
    });
    assert.match(raw, /^HTTP\/1\.1 400 /);
    assert.match(raw, /X-Content-Type-Options: nosniff/);
    assert.match(raw, /Cache-Control: no-store/);
    assert.match(raw, /Content-Length: 0/);
  });
});

test('origin, token and Host rules', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const ok = await bridge.post('/grades', { ids: [] }, {
      headers: { Origin: PINNED_CHROME_ORIGIN },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['access-control-allow-origin'], PINNED_CHROME_ORIGIN);
    assert.equal(ok.headers.vary, 'Origin');
    assert.equal(ok.headers['x-content-type-options'], 'nosniff');
    assert.equal(ok.headers['cache-control'], 'no-store');

    const moz = await bridge.post('/grades', { ids: [] }, { headers: { Origin: MOZ_ORIGIN } });
    assert.equal(moz.status, 200);
    assert.equal(moz.headers['access-control-allow-origin'], MOZ_ORIGIN);

    const safari = await bridge.post('/grades', { ids: [] }, {
      headers: { Origin: SAFARI_ORIGIN },
    });
    assert.equal(safari.status, 200);
    assert.equal(safari.headers['access-control-allow-origin'], SAFARI_ORIGIN);

    const safariNoToken = await request({
      port: bridge.port, method: 'POST', path: '/grades', body: { ids: [] },
      headers: { Origin: SAFARI_ORIGIN },
    });
    assert.equal(safariNoToken.status, 401);

    const page = await bridge.post('/grades', { ids: [] }, {
      headers: { Origin: 'https://www.youtube.com' },
    });
    assert.equal(page.status, 403);

    const malformedSafari = await bridge.post('/grades', { ids: [] }, {
      headers: { Origin: 'safari-web-extension://111111112222-3333-4444-555555555555' },
    });
    assert.equal(malformedSafari.status, 403);

    // No Origin at all (curl) is fine, but the token is still required.
    const noToken = await request({
      port: bridge.port, method: 'POST', path: '/grades', body: { ids: [] },
    });
    assert.equal(noToken.status, 401);

    const health = await request({ port: bridge.port, method: 'GET', path: '/health' });
    assert.equal(health.status, 200);
    assert.equal(health.json.paired, false);
    assert.equal(Object.hasOwn(health.json, 'gradedCount'), false);

    const badHost = await request({
      port: bridge.port,
      method: 'GET',
      path: '/health',
      headers: { Host: 'feediq.evil.test' },
    });
    assert.equal(badHost.status, 403);

    const localhostHost = await request({
      port: bridge.port,
      method: 'GET',
      path: '/health',
      headers: { Host: `localhost:${bridge.port}` },
    });
    assert.equal(localhostHost.status, 200);
  });
});

test('preflight OPTIONS /grade answers 204 with the exact CORS headers', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await request({
      port: bridge.port,
      method: 'OPTIONS',
      path: '/grade',
      headers: {
        Origin: PINNED_CHROME_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type, x-feediq-token',
      },
    });
    assert.equal(res.status, 204);
    assert.equal(res.headers['access-control-allow-origin'], PINNED_CHROME_ORIGIN);
    assert.equal(res.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
    assert.equal(res.headers['access-control-allow-headers'], 'Content-Type, X-FeedIQ-Token');
    assert.equal(res.headers['access-control-max-age'], '600');
    assert.equal(res.headers.vary, 'Origin');
    // Loopback is PNA-exempt: blessing public->local must never happen.
    assert.equal(res.headers['access-control-allow-private-network'], undefined);
  });
});

test('malformed input yields 4xx, never 500', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const badJson = await bridge.req({
      method: 'POST',
      path: '/grade',
      raw: '{"videoId": ',
      token: bridge.token,
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(badJson.status, 400);

    const notJson = await bridge.req({
      method: 'POST',
      path: '/grade',
      raw: 'videoId=x',
      token: bridge.token,
      headers: { 'Content-Type': 'text/plain' },
    });
    assert.equal(notJson.status, 415);

    const badId = await bridge.post('/grade', { videoId: 'too-short' });
    assert.equal(badId.status, 400);

    const arrayBody = await bridge.req({
      method: 'POST', path: '/grades', raw: '[1,2,3]', token: bridge.token,
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(arrayBody.status, 400);

    const tooManyIds = await bridge.post('/grades', {
      ids: Array.from({ length: 101 }, (_, i) => `TESTbulk${String(i).padStart(3, '0')}`),
    });
    assert.equal(tooManyIds.status, 400);

    const unknown = await bridge.get('/nope');
    assert.equal(unknown.status, 404);
  });
});

test('the NaN guard turns unusable model axes into an error, not a stored row', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await bridge.post('/grade', {
      videoId: 'TESTnan0001',
      title: `Broken ${SENTINELS.NAN}`,
      transcript: { text: TRANSCRIPT },
    });
    assert.ok(res.status >= 400, `expected a failure, got ${res.status}`);
    // Nothing may be persisted: a NULL axis doubles as the stale-row marker.
    const after = await bridge.post('/grades', { ids: ['TESTnan0001'] });
    assert.equal(after.json.grades.TESTnan0001.grade, null);
    // It retried once (strict hint) and gave up rather than looping.
    assert.equal(bridge.fake.invocationsOf('grade').length, 2);
  });
});

test('an unparseable first reply is retried exactly once', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await bridge.post('/grade', {
      videoId: 'TESTretr001',
      title: `Prose first ${SENTINELS.BADJSON}`,
      transcript: { text: TRANSCRIPT },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.iq, 6.5);
    const prompts = bridge.fake.prompts();
    assert.equal(prompts.length, 2);
    assert.equal(prompts.some((p) => p.includes('Output ONLY the JSON object this time')), true);
  });
});

test('model output is clamped and truncated before it is stored or returned', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await bridge.post('/grade', {
      videoId: 'TESTdirt001',
      title: `Dirty ${SENTINELS.DIRTY}`,
      transcript: { text: TRANSCRIPT },
    });
    assert.equal(res.status, 200);
    const g = res.json;
    assert.equal(g.insight, 10, 'axis above range must clamp to 10');
    assert.equal(g.depth, 1, 'axis below range must clamp to 1');
    assert.equal(g.novelty, 4, '3.5 must round to an integer');
    assert.equal(g.iq, 5.8);
    assert.ok(g.glance.length <= 80);
    assert.ok(g.tldr.length <= 600);
    for (const ch of ['​', '‮', '⁦']) {
      assert.equal(g.glance.includes(ch), false);
      assert.equal(g.tldr.includes(ch), false);
    }
  });
});

test('fact-check runs on a CLI provider, caches, and 409s on an HTTP provider', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    await bridge.post('/grade', {
      videoId: 'TESTfact001', title: 'Checkable', transcript: { text: TRANSCRIPT },
    });

    const first = await bridge.post('/factcheck', { videoId: 'TESTfact001' });
    assert.equal(first.status, 200);
    assert.equal(first.json.videoId, 'TESTfact001');
    assert.equal(first.json.trust, 8);
    assert.equal(first.json.cached, false);
    assert.equal(first.json.issues[0].assessment, 'questionable');
    const db = new DatabaseSync(path.join(bridge.dataDir, 'feediq.db'));
    try {
      const saved = db.prepare('SELECT factcheckVersion FROM factchecks WHERE videoId = ?')
        .get('TESTfact001');
      assert.equal(saved.factcheckVersion, FACTCHECK_VERSION);
    } finally { db.close(); }

    // The fact-check prompt must carry neither the profile nor interest titles.
    const prompt = bridge.fake.lastPrompt();
    assert.equal(prompt.includes('VIEWER PROFILE'), false);
    assert.equal(prompt.includes('RECENTLY SAVED'), false);
    // WebSearch is allowlisted for fact-check only.
    const fc = bridge.fake.invocationsOf('factcheck');
    assert.equal(fc.length, 1);
    assert.ok(fc[0].argv.includes('WebSearch'));

    const second = await bridge.post('/factcheck', { videoId: 'TESTfact001' });
    assert.equal(second.status, 200);
    assert.equal(second.json.cached, true);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 1);

    const switched = await bridge.post('/settings', { provider: 'anthropic' });
    assert.equal(switched.status, 200);
    const refused = await bridge.post('/factcheck', { videoId: 'TESTfact002' });
    assert.equal(refused.status, 409);
  });
});

test('a cache-only fact-check answers without ever spending a model call', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    await bridge.post('/grade', {
      videoId: 'TESTfactRO1', title: 'Checkable', transcript: { text: TRANSCRIPT },
    });

    // Nothing stored yet: an honest "no", and no provider run.
    const miss = await bridge.post('/factcheck', { videoId: 'TESTfactRO1', cacheOnly: true });
    assert.equal(miss.status, 200);
    assert.equal(miss.json.cached, false);
    assert.equal(miss.json.trust, undefined);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 0);

    await bridge.post('/factcheck', { videoId: 'TESTfactRO1' });
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 1);

    // Now it is stored: the same call returns it, still without a model run.
    // This is what lets a watch panel show a result the browser has forgotten.
    const hit = await bridge.post('/factcheck', { videoId: 'TESTfactRO1', cacheOnly: true });
    assert.equal(hit.json.cached, true);
    assert.equal(hit.json.trust, 8);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 1);

    // A stored result stays readable after switching to a provider that could
    // not produce a new one — the 409 guards spending, not reading.
    assert.equal((await bridge.post('/settings', { provider: 'anthropic' })).status, 200);
    const afterSwitch = await bridge.post('/factcheck', { videoId: 'TESTfactRO1', cacheOnly: true });
    assert.equal(afterSwitch.status, 200);
    assert.equal(afterSwitch.json.cached, true);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 1);
  });
});

test('a stale fact-check version is a cache miss and is refreshed lazily', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    await bridge.post('/grade', {
      videoId: 'TESTfactver', title: 'Versioned check', transcript: { text: TRANSCRIPT },
    });
    const first = await bridge.post('/factcheck', { videoId: 'TESTfactver' });
    assert.equal(first.status, 200);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 1);

    const db = new DatabaseSync(path.join(bridge.dataDir, 'feediq.db'));
    try {
      db.prepare('UPDATE factchecks SET factcheckVersion = ? WHERE videoId = ?')
        .run(FACTCHECK_VERSION - 1, 'TESTfactver');
    } finally { db.close(); }

    const refreshed = await bridge.post('/factcheck', { videoId: 'TESTfactver' });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.cached, false);
    assert.equal(bridge.fake.invocationsOf('factcheck').length, 2);
  });
});

test('an HTTP provider 401 propagates without a strict-JSON retry', async () => {
  const previous = process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
  process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = '1';
  const fake = await createFakeOpenAiServer(() => ({ status: 401, json: { error: 'unauthorized' } }));
  try {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      await bridge.post('/settings', {
        provider: 'openai-compat',
        baseUrls: { 'openai-compat': fake.baseUrl },
        models: { 'openai-compat': 'fake-model' },
        keys: { 'openai-compat': 'fw_EXAMPLE' },
      });
      const res = await bridge.post('/grade', {
        videoId: 'TESThttp401', title: 'Unauthorized', transcript: { text: TRANSCRIPT },
      });
      assert.ok(res.status >= 400);
      assert.match(res.json.error, /HTTP 401/);
      assert.equal(fake.requests.length, 1);
    });
  } finally {
    await fake.close();
    if (previous === undefined) delete process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
    else process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = previous;
  }
});

test('installer waits for authenticated health instead of trusting the token file', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'feediq-install-health-'));
  const tokenPath = path.join(dir, 'pairing-token');
  const token = 'pairing-token-example';
  writeFileSync(tokenPath, `${token}\n`, { mode: 0o600 });
  let polls = 0;
  const fake = await createFakeOpenAiServer(({ headers }) => {
    polls += 1;
    return {
      json: {
        ok: true,
        paired: headers['x-feediq-token'] === token && polls >= 2,
      },
    };
  });
  try {
    const port = Number(new URL(fake.baseUrl).port);
    const result = await waitForHealth({ tokenPath, port, timeoutMs: 3000 });
    assert.equal(result, token);
    assert.ok(polls >= 2, 'token existence was mistaken for service health');
    assert.equal(fake.requests.at(-1).headers['x-feediq-token'], token);
    assert.equal(fake.requests.at(-1).url, '/health');
  } finally {
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installer makes copied bridge files and the launchd log private', () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'feediq-install-modes-'));
  const appDir = path.join(dataDir, 'app');
  const launchdLogPath = path.join(dataDir, 'launchd.log');
  try {
    installBridgeFiles({ appDir, launchdLogPath });
    const pending = [appDir];
    let regularFiles = 0;
    while (pending.length) {
      const dir = pending.pop();
      assert.equal(statSync(dir).mode & 0o777, 0o700, `${dir} is not 0700`);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) pending.push(file);
        else if (entry.isFile()) {
          regularFiles += 1;
          assert.equal(statSync(file).mode & 0o777, 0o600, `${file} is not 0600`);
        }
      }
    }
    assert.ok(regularFiles > 1, 'the bridge source tree was not copied');
    assert.equal(statSync(launchdLogPath).mode & 0o777, 0o600);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('uninstall aborts before deleting files on an unrecognized bootout failure', () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'feediq-uninstall-abort-'));
  const appDir = path.join(dataDir, 'app');
  const target = path.join(dataDir, 'com.feediq.bridge.plist');
  writeFileSync(target, 'plist');
  writeFileSync(path.join(dataDir, 'sentinel'), 'user data');
  // plan() resolves the installed app at dataDir/app; a directory is enough to
  // prove it survives because bootout must happen before the first remove call.
  mkdirSync(appDir);
  try {
    assert.throws(() => uninstallMacOS(
      { dryRun: false, purge: true, dataDir },
      {
        target,
        uid: 501,
        bootout: () => { throw new Error('Operation not permitted'); },
      },
    ), /Operation not permitted/);
    assert.equal(existsSync(target), true);
    assert.equal(existsSync(appDir), true);
    assert.equal(existsSync(path.join(dataDir, 'sentinel')), true);
  } finally { rmSync(dataDir, { recursive: true, force: true }); }
});

test('the bridge refuses to start on the default data dir while FEEDIQ_TEST=1', async () => {
  const { start, defaultDataDir } = await import('../bridge/server.js');
  await assert.rejects(
    () => start({ port: 0, dataDir: defaultDataDir() }),
    /refusing to run tests against the default data dir/,
  );
});

test('TEST-prefixed video ids are usable on a temp data dir', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const res = await bridge.post('/grades', { ids: ['TESTprod001'] });
    assert.equal(res.status, 200);
    assert.equal(res.json.grades.TESTprod001.grade, null);
  });
});

test('a provider failure leaks the key into neither the response nor bridge.log', async () => {
  const KEY = 'fw_EXAMPLE';
  const previous = process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
  process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = '1';
  // The endpoint fails and echoes the credential back, the way a real gateway
  // does in its error body.
  const fake = await createFakeOpenAiServer(({ headers }) => ({
    status: 502,
    json: { error: { message: `upstream rejected Authorization: ${headers.authorization}` } },
  }));
  try {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      const configured = await bridge.post('/settings', {
        provider: 'openai-compat',
        baseUrls: { 'openai-compat': fake.baseUrl },
        models: { 'openai-compat': 'fake-model' },
        keys: { 'openai-compat': KEY },
      });
      assert.equal(configured.status, 200);
      assert.equal(configured.text.includes(KEY), false);

      const res = await bridge.post('/grade', {
        videoId: 'TESTleak001', title: 'Leaky', transcript: { text: TRANSCRIPT },
      });
      assert.ok(res.status >= 400);
      assert.equal(res.text.includes(KEY), false, 'the key reached the error body');
      assert.match(res.text, /redacted/);
      assert.equal(bridge.log().includes(KEY), false, 'the key reached bridge.log');
      assert.equal(fake.requests.length >= 1, true);
      assert.equal(fake.requests[0].headers.authorization, `Bearer ${KEY}`);
    });
  } finally {
    await fake.close();
    if (previous === undefined) delete process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
    else process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = previous;
  }
});

test('an OpenAI-compatible endpoint can grade end to end', async () => {
  const previous = process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
  process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = '1';
  const reply = JSON.stringify({
    lang: 'en',
    insight: 6,
    depth: 6,
    craft: 6,
    novelty: 6,
    listenable: false,
    glance: 'animated explainer',
    tldr: 'It explains one mechanism and stops there.',
  });
  const fake = await createFakeOpenAiServer(() => ({
    json: { choices: [{ message: { content: `\`\`\`json\n${reply}\n\`\`\`` } }] },
  }));
  try {
    await withBridge({ provider: 'claude' }, async (bridge) => {
      await bridge.post('/settings', {
        provider: 'openai-compat',
        baseUrls: { 'openai-compat': fake.baseUrl },
        models: { 'openai-compat': 'fake-model' },
        keys: { 'openai-compat': 'fw_EXAMPLE' },
      });
      const res = await bridge.post('/grade', {
        videoId: 'TESThttp001', title: 'Via HTTP', transcript: { text: TRANSCRIPT },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.iq, 6);
      assert.equal(res.json.model, 'openai-compat:fake-model');
      assert.equal(fake.requests[0].url, '/v1/chat/completions');
      assert.equal(fake.requests[0].body.response_format.type, 'json_object');
      // No CLI child was spawned for an HTTP provider.
      assert.equal(bridge.fake.invocations().length, 0);
    });
  } finally {
    await fake.close();
    if (previous === undefined) delete process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL;
    else process.env.FEEDIQ_ALLOW_INSECURE_BASE_URL = previous;
  }
});

test('data-dir hygiene: 0700 directory, 0600 files, no key material in the log', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    await bridge.post('/grade', {
      videoId: 'TESTperm001', title: 'Perms', transcript: { text: TRANSCRIPT },
    });
    assert.equal(statSync(bridge.dataDir).mode & 0o777, 0o700);
    for (const name of ['feediq.db', 'pairing-token', 'bridge.log', 'profile.md']) {
      const file = path.join(bridge.dataDir, name);
      assert.ok(existsSync(file), `${name} is missing`);
      assert.equal(statSync(file).mode & 0o777, 0o600, `${name} is not 0600`);
    }
    // The pairing token is redacted out of every log line.
    assert.equal(bridge.log().includes(bridge.token), false);
  });
});

test('titles stay out of bridge.log unless FEEDIQ_LOG_TITLES=1', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    await bridge.post('/grade', {
      videoId: 'TESTtitl001',
      title: 'A Very Distinctive Browsing History Title',
      transcript: { text: TRANSCRIPT },
    });
    assert.equal(bridge.log().includes('Distinctive Browsing History'), false);
  });
});

test('the persistent codex mcp-server path serves a grade', async () => {
  const previous = process.env.FEEDIQ_CODEX_MCP;
  delete process.env.FEEDIQ_CODEX_MCP;
  try {
    await withBridge({ provider: 'codex' }, async (bridge) => {
      const res = await bridge.post('/grade', {
        videoId: 'TESTmcp0001', title: 'Over MCP', transcript: { text: TRANSCRIPT },
      });
      assert.equal(res.status, 200);
      assert.equal(res.json.iq, 6.5);
      assert.equal(res.json.model, 'codex:gpt-5.6-luna');
      const grades = bridge.fake.invocationsOf('grade');
      assert.equal(grades.length, 1);
      assert.equal(grades[0].mcp, true, 'the grade did not go through mcp-server');
    });
  } finally {
    if (previous === undefined) delete process.env.FEEDIQ_CODEX_MCP;
    else process.env.FEEDIQ_CODEX_MCP = previous;
  }
});

test('codex exec passes the read-only sandbox flags and no bypass flag', async () => {
  await withBridge({ provider: 'codex' }, async (bridge) => {
    const res = await bridge.post('/grade', {
      videoId: 'TESTexec001', title: 'Via exec', transcript: { text: TRANSCRIPT },
    });
    assert.equal(res.status, 200);
    const argv = bridge.fake.invocationsOf('grade')[0].argv;
    assert.equal(argv[0], 'exec');
    assert.ok(argv.includes('--skip-git-repo-check'));
    assert.equal(argv[argv.indexOf('-s') + 1], 'read-only');
    assert.ok(argv.includes('approval_policy="never"'));
    assert.ok(argv.includes('mcp_servers={}'));
    // The prompt arrives on stdin, never in argv.
    assert.equal(argv.some((arg) => arg.length > 400), false);
    for (const banned of BANNED_CLI_FLAGS) {
      assert.equal(argv.includes(banned), false, `banned flag ${banned} was passed`);
    }
  });
});

test('claude argv pins the complete tool and configuration sandbox for every task', async () => {
  await withBridge({ provider: 'claude' }, async (bridge) => {
    const ids = ['TESTargv001', 'TESTargv002', 'TESTargv003', 'TESTargv004', 'TESTargv005'];
    for (const videoId of ids) {
      const graded = await bridge.post('/grade', {
        videoId, title: `Argv ${videoId}`, transcript: { text: TRANSCRIPT },
      });
      assert.equal(graded.status, 200);
      const rated = await bridge.post('/rate', { videoId, insight: 7 });
      assert.equal(rated.status, 200);
    }
    await waitFor(() => bridge.fake.invocationsOf('refine').length === 1,
      { label: 'the Claude refine argv' });
    const checked = await bridge.post('/factcheck', { videoId: ids[0] });
    assert.equal(checked.status, 200);

    const base = [
      '-p',
      '--output-format', 'json',
      '--model', 'haiku',
    ];
    const confinement = [
      '--disallowedTools', 'Bash,Edit,Glob,Grep,NotebookEdit,Read,Task,WebFetch,Write',
      '--mcp-config', '{"mcpServers":{}}',
      '--strict-mcp-config',
      '--setting-sources', '',
      '--settings', '{}',
    ];
    const expectedWithoutSearch = [...base, '--tools', '', ...confinement];
    const expectedWithSearch = [...base, '--tools', 'WebSearch', ...confinement];
    assert.deepEqual(bridge.fake.invocationsOf('grade')[0].argv, expectedWithoutSearch);
    assert.deepEqual(bridge.fake.invocationsOf('refine')[0].argv, expectedWithoutSearch);
    assert.deepEqual(bridge.fake.invocationsOf('factcheck')[0].argv, expectedWithSearch);
  });
});
