// Schema creation and additive, idempotent migrations.
//
// The database holds user data (grades, transcripts, ratings): migrations are
// CREATE TABLE IF NOT EXISTS plus ADD COLUMN only. Nothing here ever drops or
// rewrites a column, and running the whole list twice is a no-op.

/** Base schema. Every statement is safe to re-run. */
const TABLES = [
  `CREATE TABLE IF NOT EXISTS grades (
     videoId TEXT PRIMARY KEY,
     title TEXT,
     channel TEXT,
     insight INTEGER,
     depth INTEGER,
     craft INTEGER,
     novelty INTEGER,
     iq REAL,
     listenable INTEGER,
     glance TEXT,
     tldr TEXT,
     lang TEXT,
     model TEXT,
     transcript TEXT,
     transcriptWords INTEGER,
     transcriptVersion INTEGER,
     gradeVersion INTEGER,
     gradedAt TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS feedback (
     videoId TEXT PRIMARY KEY,
     userInsight INTEGER,
     userDepth INTEGER,
     userCraft INTEGER,
     userNovelty INTEGER,
     modelInsight INTEGER,
     modelDepth INTEGER,
     modelCraft INTEGER,
     modelNovelty INTEGER,
     title TEXT,
     channel TEXT,
     tldr TEXT,
     comment TEXT,
     ratedAt TEXT
   )`,
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  `CREATE TABLE IF NOT EXISTS interests (
     videoId TEXT PRIMARY KEY,
     title TEXT,
     addedAt TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS factchecks (
     videoId TEXT PRIMARY KEY,
     json TEXT,
     model TEXT,
     checkedAt TEXT
   )`,
  'CREATE INDEX IF NOT EXISTS idx_interests_addedAt ON interests (addedAt DESC)',
  'CREATE INDEX IF NOT EXISTS idx_feedback_ratedAt ON feedback (ratedAt)',
];

// Additive column migrations appended over time. A statement whose column
// already exists throws and is ignored - that is the idempotence mechanism.
const ADDITIVE = [
  // (none yet: v1 is the initial schema)
];

/** Bumped whenever TABLES/ADDITIVE change; informational only. */
export const SCHEMA_VERSION = 1;

/**
 * Create the schema and apply every additive migration.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {void}
 */
export function applyMigrations(db) {
  for (const sql of TABLES) db.exec(sql);
  for (const sql of ADDITIVE) {
    try { db.exec(sql); } catch { /* column already present */ }
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}
