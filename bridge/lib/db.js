// SQLite storage (node:sqlite, zero npm deps).
//
// The database file and its WAL siblings are 0600 and re-chmod'ed after every
// write path: mode arguments only apply on create, and SQLite recreates
// -wal/-shm freely. API keys are NEVER stored here - the file gets copied for
// evals and debugging.

import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { applyMigrations } from './migrations.js';

/**
 * @typedef {object} Store
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {(videoId: string) => any} getGrade
 * @property {(row: any) => void} putGrade
 * @property {() => any[]} gradeMarkers
 * @property {(videoId: string) => any} getFeedback
 * @property {(row: any, historyIdentity?: any) => void} putFeedback
 * @property {() => any[]} allFeedback
 * @property {() => number} countRated
 * @property {(key: string) => string|null} metaGet
 * @property {(key: string, value: string) => void} metaPut
 * @property {(videoId: string, title: string|null, addedAt: string) => void} putInterest
 * @property {(limit?: number) => {title: string}[]} recentInterests
 * @property {(videoId: string) => any} getFactcheck
 * @property {(videoId: string, json: string, model: string, checkedAt: string,
 *   factcheckVersion: number) => void} putFactcheck
 * @property {() => void} harden
 * @property {() => void} close
 */

/**
 * Open (creating if needed) the bridge database in `dataDir`.
 * @param {string} dataDir
 * @returns {Store}
 */
export function openDatabase(dataDir) {
  const file = path.join(dataDir, 'feediq.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  applyMigrations(db);

  const harden = () => {
    for (const suffix of ['', '-wal', '-shm']) {
      try { chmodSync(file + suffix, 0o600); } catch { /* absent: nothing to harden */ }
    }
  };
  harden();

  const qGetGrade = db.prepare('SELECT * FROM grades WHERE videoId = ?');
  const qPutGrade = db.prepare(`INSERT OR REPLACE INTO grades
    (videoId, title, channel, insight, depth, craft, novelty, iq, listenable, glance, tldr,
     lang, model, transcript, transcriptWords, transcriptVersion, gradeVersion, contentHash,
     durationSec, confidence, gradedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // Freshness is decided by grades.isCurrentGrade() in JS, never by inline SQL:
  // this projection carries exactly the columns that predicate reads.
  const qGradeMarkers = db.prepare(`SELECT videoId, title, channel, insight, depth, craft, novelty,
     transcript, transcriptWords, transcriptVersion, gradeVersion, contentHash, durationSec
     FROM grades`);
  const qGetFeedback = db.prepare('SELECT * FROM feedback WHERE videoId = ?');
  const qPutFeedback = db.prepare(`INSERT OR REPLACE INTO feedback
    (videoId, userInsight, userDepth, userCraft, userNovelty,
     modelInsight, modelDepth, modelCraft, modelNovelty,
     title, channel, tldr, comment, gradeVersion, transcriptVersion, contentHash, ratedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const qAppendRating = db.prepare(`INSERT INTO ratingHistory
    (videoId, userInsight, userDepth, userCraft, userNovelty,
     modelInsight, modelDepth, modelCraft, modelNovelty,
     title, channel, tldr, comment, gradeVersion, transcriptVersion, contentHash,
     identityMatched, ratedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const qAllFeedback = db.prepare('SELECT * FROM feedback ORDER BY ratedAt');
  const qCountRated = db.prepare('SELECT COUNT(*) AS n FROM feedback');
  const qMetaGet = db.prepare('SELECT value FROM meta WHERE key = ?');
  const qMetaPut = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  const qPutInterest = db.prepare(`INSERT OR REPLACE INTO interests
    (videoId, title, addedAt) VALUES (?, ?, ?)`);
  const qRecentInterests = db.prepare(`SELECT title FROM interests
    WHERE title IS NOT NULL AND title <> '' ORDER BY addedAt DESC LIMIT ?`);
  const qGetFactcheck = db.prepare('SELECT * FROM factchecks WHERE videoId = ?');
  const qPutFactcheck = db.prepare(`INSERT OR REPLACE INTO factchecks
    (videoId, json, model, checkedAt, factcheckVersion) VALUES (?, ?, ?, ?, ?)`);

  return {
    db,
    file,
    getGrade: (videoId) => qGetGrade.get(videoId) ?? null,
    putGrade(row) {
      qPutGrade.run(row.videoId, row.title, row.channel, row.insight, row.depth, row.craft,
        row.novelty, row.iq, row.listenable, row.glance, row.tldr, row.lang, row.model,
        row.transcript, row.transcriptWords, row.transcriptVersion, row.gradeVersion,
        row.contentHash, row.durationSec, row.confidence, row.gradedAt);
      harden();
    },
    gradeMarkers: () => qGradeMarkers.all(),
    getFeedback: (videoId) => qGetFeedback.get(videoId) ?? null,
    putFeedback(row, historyIdentity = null) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const common = [
          row.videoId, row.userInsight, row.userDepth, row.userCraft, row.userNovelty,
          row.modelInsight, row.modelDepth, row.modelCraft, row.modelNovelty,
          row.title, row.channel, row.tldr, row.comment,
        ];
        qAppendRating.run(
          ...common,
          historyIdentity?.gradeVersion ?? row.gradeVersion,
          historyIdentity?.transcriptVersion ?? row.transcriptVersion,
          historyIdentity?.contentHash ?? row.contentHash,
          historyIdentity ? Number(historyIdentity.identityMatched) : null,
          row.ratedAt,
        );
        qPutFeedback.run(
          ...common,
          row.gradeVersion, row.transcriptVersion, row.contentHash, row.ratedAt,
        );
        db.exec('COMMIT');
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* preserve the write failure */ }
        throw error;
      }
      harden();
    },
    allFeedback: () => qAllFeedback.all(),
    countRated: () => Number(qCountRated.get()?.n ?? 0),
    metaGet: (key) => qMetaGet.get(key)?.value ?? null,
    metaPut(key, value) {
      qMetaPut.run(key, String(value));
      harden();
    },
    putInterest(videoId, title, addedAt) {
      qPutInterest.run(videoId, title, addedAt);
      harden();
    },
    recentInterests: (limit = 15) => qRecentInterests.all(limit),
    getFactcheck: (videoId) => qGetFactcheck.get(videoId) ?? null,
    putFactcheck(videoId, json, model, checkedAt, factcheckVersion) {
      qPutFactcheck.run(videoId, json, model, checkedAt, factcheckVersion);
      harden();
    },
    harden,
    close() {
      try { db.close(); } catch { /* already closed */ }
    },
  };
}
