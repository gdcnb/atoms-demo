import { getDb } from "./db";

export const MAX_PROMPT = 2000;

export function listProjects(ownerId: string) {
  return getDb()
    .prepare("SELECT id, title, status, created_at FROM projects WHERE owner_id = ? ORDER BY created_at DESC")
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
    .prepare("SELECT id, role, content, created_at FROM messages WHERE project_id = ? ORDER BY created_at")
    .all(id);
  const versions = db
    .prepare("SELECT id, seq, summary, html, created_at FROM versions WHERE project_id = ? ORDER BY seq")
    .all(id);
  return { project, messages, versions };
}
