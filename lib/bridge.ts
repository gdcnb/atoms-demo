import { getDb } from "./db";
import { APP_KEY_MAX, APP_VALUE_MAX } from "./preview";

const MAX_KEYS = 100;

function ownsProject(ownerId: string, projectId: string) {
  return !!getDb().prepare("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?").get(projectId, ownerId);
}

function validateEntry(key: string, value: unknown) {
  if (!key || key.length > APP_KEY_MAX) return { error: "bad_key" as const };
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return { error: "bad_value" as const };
  if (serialized.length > APP_VALUE_MAX) return { error: "too_large" as const };
  return { ok: true as const, serialized };
}

function parseRows(rows: Record<string, unknown>[]) {
  const data: Record<string, unknown> = {};
  for (const row of rows) {
    try { data[String(row.key)] = JSON.parse(String(row.value)); } catch {}
  }
  return data;
}

export function getAppData(ownerId: string, projectId: string) {
  if (!ownsProject(ownerId, projectId)) return null;
  const rows = getDb().prepare("SELECT key, value FROM app_data WHERE project_id = ?").all(projectId);
  return parseRows(rows);
}

export type DataError = "not_found" | "bad_key" | "bad_value" | "too_large" | "too_many";

export function putAppData(
  ownerId: string,
  projectId: string,
  key: string,
  value: unknown,
): { ok: true } | { ok: false; error: DataError } {
  if (!ownsProject(ownerId, projectId)) return { ok: false, error: "not_found" };
  const checked = validateEntry(key, value);
  if (!checked.ok) return { ok: false, error: checked.error };

  const db = getDb();
  const existing = db.prepare("SELECT 1 FROM app_data WHERE project_id = ? AND key = ?").get(projectId, key);
  if (!existing) {
    const { count } = db.prepare("SELECT COUNT(*) count FROM app_data WHERE project_id = ?").get(projectId) as { count: number };
    if (count >= MAX_KEYS) return { ok: false, error: "too_many" };
  }
  db.prepare(
    "INSERT INTO app_data (project_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(projectId, key, checked.serialized, Date.now());
  return { ok: true };
}

// 公开应用的访客数据空间：按 project + 匿名访客隔离
export function getVisitorAppData(projectId: string, visitorId: string) {
  const rows = getDb()
    .prepare("SELECT key, value FROM app_visitor_data WHERE project_id = ? AND visitor_id = ?")
    .all(projectId, visitorId);
  return parseRows(rows);
}

export function putVisitorAppData(
  projectId: string,
  visitorId: string,
  key: string,
  value: unknown,
): { ok: true } | { ok: false; error: DataError } {
  const checked = validateEntry(key, value);
  if (!checked.ok) return { ok: false, error: checked.error };

  const db = getDb();
  const existing = db
    .prepare("SELECT 1 FROM app_visitor_data WHERE project_id = ? AND visitor_id = ? AND key = ?")
    .get(projectId, visitorId, key);
  if (!existing) {
    const { count } = db
      .prepare("SELECT COUNT(*) count FROM app_visitor_data WHERE project_id = ? AND visitor_id = ?")
      .get(projectId, visitorId) as { count: number };
    if (count >= MAX_KEYS) return { ok: false, error: "too_many" };
  }
  db.prepare(
    "INSERT INTO app_visitor_data (project_id, visitor_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, visitor_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(projectId, visitorId, key, checked.serialized, Date.now());
  return { ok: true };
}
