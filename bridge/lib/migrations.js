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
     contentHash TEXT,
     durationSec REAL,
     confidence REAL,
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
     gradeVersion INTEGER,
     transcriptVersion INTEGER,
     contentHash TEXT,
     ratedAt TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS ratingHistory (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     legacyKey TEXT UNIQUE,
     videoId TEXT NOT NULL,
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
     gradeVersion INTEGER,
     transcriptVersion INTEGER,
     contentHash TEXT,
     identityMatched INTEGER CHECK (identityMatched IS NULL OR identityMatched IN (0, 1)),
     ratedAt TEXT,
     CHECK (legacyKey IS NOT NULL OR
       (gradeVersion IS NOT NULL AND transcriptVersion IS NOT NULL AND contentHash IS NOT NULL))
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
     checkedAt TEXT,
     factcheckVersion INTEGER
   )`,
  'CREATE INDEX IF NOT EXISTS idx_interests_addedAt ON interests (addedAt DESC)',
  'CREATE INDEX IF NOT EXISTS idx_feedback_ratedAt ON feedback (ratedAt)',
  'CREATE INDEX IF NOT EXISTS idx_ratingHistory_video_ratedAt ON ratingHistory (videoId, ratedAt DESC, id DESC)',
  `CREATE TRIGGER IF NOT EXISTS ratingHistory_no_update
     BEFORE UPDATE ON ratingHistory BEGIN
       SELECT RAISE(ABORT, 'rating history is append-only');
     END`,
  `CREATE TRIGGER IF NOT EXISTS ratingHistory_no_delete
     BEFORE DELETE ON ratingHistory BEGIN
       SELECT RAISE(ABORT, 'rating history is append-only');
     END`,
];

// Additive column migrations appended over time. Idempotence comes from schema
// inspection: a real ALTER failure must abort the transaction, never masquerade
// as an already-present column.
const ADDITIVE = [
  {
    table: 'grades',
    column: 'contentHash',
    sql: 'ALTER TABLE grades ADD COLUMN contentHash TEXT',
  },
  {
    table: 'grades',
    column: 'confidence',
    sql: 'ALTER TABLE grades ADD COLUMN confidence REAL',
  },
  {
    table: 'grades',
    column: 'durationSec',
    sql: 'ALTER TABLE grades ADD COLUMN durationSec REAL',
  },
  {
    table: 'feedback',
    column: 'gradeVersion',
    sql: 'ALTER TABLE feedback ADD COLUMN gradeVersion INTEGER',
  },
  {
    table: 'feedback',
    column: 'transcriptVersion',
    sql: 'ALTER TABLE feedback ADD COLUMN transcriptVersion INTEGER',
  },
  {
    table: 'feedback',
    column: 'contentHash',
    sql: 'ALTER TABLE feedback ADD COLUMN contentHash TEXT',
  },
  {
    table: 'factchecks',
    column: 'factcheckVersion',
    sql: 'ALTER TABLE factchecks ADD COLUMN factcheckVersion INTEGER',
  },
  {
    table: 'ratingHistory',
    column: 'identityMatched',
    sql: 'ALTER TABLE ratingHistory ADD COLUMN identityMatched INTEGER',
  },
];

// Existing feedback rows are the complete rating data available to an old
// bridge. Copy each exactly once into immutable history. Their identity fields
// stay NULL because pre-hash software could not know the content hash; joining
// them to today's grade would silently invent an attribution.
const DATA_MIGRATIONS = [
  {
    version: 3,
    sql: `INSERT OR IGNORE INTO ratingHistory
    (legacyKey, videoId, userInsight, userDepth, userCraft, userNovelty,
     modelInsight, modelDepth, modelCraft, modelNovelty,
     title, channel, tldr, comment, gradeVersion, transcriptVersion, contentHash, ratedAt)
   SELECT 'legacy:' || videoId, videoId,
     userInsight, userDepth, userCraft, userNovelty,
     modelInsight, modelDepth, modelCraft, modelNovelty,
     title, channel, tldr, comment, NULL, NULL, NULL, ratedAt
   FROM feedback`,
  },
];

/** Bumped whenever TABLES/ADDITIVE change; informational only. */
export const SCHEMA_VERSION = 4;

/**
 * Create the schema and apply every additive migration.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {void}
 */
export function applyMigrations(db) {
  const previousVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const sql of TABLES) db.exec(sql);
    for (const migration of ADDITIVE) {
      const columns = db.prepare(`PRAGMA table_info(${migration.table})`).all();
      if (!columns.some((row) => row.name === migration.column)) db.exec(migration.sql);
    }
    for (const migration of DATA_MIGRATIONS)
      if (previousVersion < migration.version) db.exec(migration.sql);
    // user_version is the commit marker: never advance it before every DDL
    // statement has succeeded inside the same transaction.
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve the migration failure */ }
    throw error;
  }
}
