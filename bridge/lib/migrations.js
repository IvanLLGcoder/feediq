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
     checkedAt TEXT,
     factcheckVersion INTEGER
   )`,
  'CREATE INDEX IF NOT EXISTS idx_interests_addedAt ON interests (addedAt DESC)',
  'CREATE INDEX IF NOT EXISTS idx_feedback_ratedAt ON feedback (ratedAt)',
];

// Additive column migrations appended over time. Idempotence comes from schema
// inspection: a real ALTER failure must abort the transaction, never masquerade
// as an already-present column.
const ADDITIVE = [
  {
    table: 'factchecks',
    column: 'factcheckVersion',
    sql: 'ALTER TABLE factchecks ADD COLUMN factcheckVersion INTEGER',
  },
];

/** Bumped whenever TABLES/ADDITIVE change; informational only. */
export const SCHEMA_VERSION = 2;

/**
 * Create the schema and apply every additive migration.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {void}
 */
export function applyMigrations(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const sql of TABLES) db.exec(sql);
    for (const migration of ADDITIVE) {
      const columns = db.prepare(`PRAGMA table_info(${migration.table})`).all();
      if (!columns.some((row) => row.name === migration.column)) db.exec(migration.sql);
    }
    // user_version is the commit marker: never advance it before every DDL
    // statement has succeeded inside the same transaction.
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve the migration failure */ }
    throw error;
  }
}
