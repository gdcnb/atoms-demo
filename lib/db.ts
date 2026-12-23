import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', current_version_id TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id, created_at);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL, status TEXT NOT NULL, steps TEXT NOT NULL DEFAULT '[]',
  error TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
  seq INTEGER NOT NULL, run_id TEXT, html TEXT NOT NULL, summary TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(project_id, seq));
CREATE TABLE IF NOT EXISTS app_data (
  project_id TEXT NOT NULL REFERENCES projects(id), key TEXT NOT NULL,
  value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(project_id, key));
CREATE TABLE IF NOT EXISTS usage_log (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, owner_id TEXT NOT NULL, ip TEXT NOT NULL,
  run_id TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, duration_ms INTEGER,
  created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS usage_day ON usage_log(day, owner_id, ip);
CREATE TABLE IF NOT EXISTS seed_copies (
  owner_id TEXT NOT NULL, slug TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
  created_at INTEGER NOT NULL, PRIMARY KEY(owner_id, slug));
CREATE TABLE IF NOT EXISTS publications (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  slug TEXT UNIQUE NOT NULL,
  version_id TEXT NOT NULL REFERENCES versions(id),
  published_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS app_visitor_data (
  project_id TEXT NOT NULL REFERENCES projects(id),
  visitor_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(project_id, visitor_id, key));
CREATE TABLE IF NOT EXISTS candidates (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
  project_id TEXT NOT NULL REFERENCES projects(id), kind TEXT NOT NULL,
  html TEXT NOT NULL, instruction TEXT NOT NULL DEFAULT '',
  flows TEXT NOT NULL DEFAULT '[]', attempt INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending', report TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS candidates_run ON candidates(run_id, created_at);
CREATE INDEX IF NOT EXISTS candidates_project ON candidates(project_id, created_at);
CREATE TABLE IF NOT EXISTS version_checks (
  version_id TEXT PRIMARY KEY REFERENCES versions(id),
  flows TEXT NOT NULL DEFAULT '[]', report TEXT,
  created_at INTEGER NOT NULL);
`;

const globalForDb = globalThis as unknown as { db?: DatabaseSync };

// 首次请求时才打开数据库，避免构建阶段访问文件
export function getDb() {
  if (!globalForDb.db) {
    const path = process.env.DB_PATH || "data/dev.db";
    mkdirSync(dirname(path), { recursive: true });
    const db = new DatabaseSync(path);
    db.exec(SCHEMA);
    globalForDb.db = db;
  }
  return globalForDb.db;
}
