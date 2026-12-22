import { getDb } from "./db";
import { APP_KEY_MAX, APP_VALUE_MAX } from "./preview";

const MAX_KEYS = 100;

function ownsProject(ownerId: string, projectId: string) {
  return !!getDb().prepare("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?").get(projectId, ownerId);
}

export function getAppData(ownerId: string, projectId: string) {
  if (!ownsProject(ownerId, projectId)) return null;
  const rows = getDb().prepare("SELECT key, value FROM app_data WHERE project_id = ?").all(projectId);
  const data: Record<string, unknown> = {};
  for (const row of rows) {
    try { data[String(row.key)] = JSON.parse(String(row.value)); } catch {}
  }
  return data;
}

export type DataError = "not_found" | "bad_key" | "bad_value" | "too_large" | "too_many";

export function putAppData(
  ownerId: string,
  projectId: string,
  key: string,
  value: unknown,
): { ok: true } | { ok: false; error: DataError } {
  if (!ownsProject(ownerId, projectId)) return { ok: false, error: "not_found" };
  if (!key || key.length > APP_KEY_MAX) return { ok: false, error: "bad_key" };
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return { ok: false, error: "bad_value" };
  if (serialized.length > APP_VALUE_MAX) return { ok: false, error: "too_large" };

  const db = getDb();
  const existing = db.prepare("SELECT 1 FROM app_data WHERE project_id = ? AND key = ?").get(projectId, key);
  if (!existing) {
    const { count } = db.prepare("SELECT COUNT(*) count FROM app_data WHERE project_id = ?").get(projectId) as { count: number };
    if (count >= MAX_KEYS) return { ok: false, error: "too_many" };
  }
  db.prepare(
    "INSERT INTO app_data (project_id, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  ).run(projectId, key, serialized, Date.now());
  return { ok: true };
}
