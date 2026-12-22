import { getDb } from "./db";
import { getProjectPublication } from "./publications";

export const MAX_PROMPT = 2000;

function parseSteps(raw: unknown): string[] {
  try {
    const parsed = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function listProjects(ownerId: string) {
  return getDb()
    .prepare(`
      SELECT p.id, p.title, p.status, p.created_at,
        (SELECT COUNT(*) FROM versions v WHERE v.project_id = p.id) AS version_count,
        COALESCE((SELECT MAX(m.created_at) FROM messages m WHERE m.project_id = p.id), p.created_at) AS updated_at
      FROM projects p
      WHERE p.owner_id = ?
      ORDER BY updated_at DESC, p.created_at DESC
    `)
    .all(ownerId);
}

export function createProject(ownerId: string, prompt: string) {
  const db = getDb();
  const id = crypto.randomUUID();
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO projects (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)")
      .run(id, ownerId, prompt.slice(0, 30), now);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
      .run(crypto.randomUUID(), id, prompt, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return id;
}

// 归属校验放在查询条件里：别人的项目按不存在处理
export function getProject(ownerId: string, id: string) {
  const db = getDb();
  const project = db
    .prepare("SELECT id, title, status, current_version_id, created_at FROM projects WHERE id = ? AND owner_id = ?")
    .get(id, ownerId);
  if (!project) return null;
  const messages = db
    .prepare("SELECT id, role, content, created_at FROM messages WHERE project_id = ? ORDER BY created_at, rowid")
    .all(id);
  const versions = db
    .prepare("SELECT id, seq, run_id, summary, html, created_at FROM versions WHERE project_id = ? ORDER BY seq")
    .all(id);
  const runs = db
    .prepare("SELECT id, kind, status, steps, error, created_at FROM runs WHERE project_id = ? ORDER BY created_at, rowid")
    .all(id)
    .map((run) => ({ ...run, steps: parseSteps(run.steps) }));
  return { project, messages, versions, runs, publication: getProjectPublication(id) };
}
