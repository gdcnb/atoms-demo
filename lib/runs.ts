import { getDb } from "./db";

export function startRun(ownerId: string, projectId: string) {
  const db = getDb();
  // 超过 10 分钟仍是 running 的视为进程中断遗留
  db.prepare("UPDATE runs SET status = 'failed' WHERE status = 'running' AND created_at < ?").run(Date.now() - 600_000);
  const busy = db.prepare(
    "SELECT 1 FROM runs r JOIN projects p ON p.id = r.project_id WHERE p.owner_id = ? AND r.status = 'running'",
  ).get(ownerId);
  if (busy) return null;
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO runs (id, project_id, kind, status, created_at) VALUES (?, ?, 'generate', 'running', ?)")
    .run(id, projectId, Date.now());
  return id;
}

export function saveVersion(projectId: string, runId: string, html: string) {
  const db = getDb();
  const id = crypto.randomUUID();
  const { seq } = db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 seq FROM versions WHERE project_id = ?").get(projectId) as { seq: number };
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, seq, runId, html, `版本 ${seq}`, now);
    db.prepare("UPDATE projects SET current_version_id = ?, status = 'ready' WHERE id = ?").run(id, projectId);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)")
      .run(crypto.randomUUID(), projectId, `已生成版本 ${seq}，可以在右侧试用。`, now);
    db.prepare("UPDATE runs SET status = 'succeeded' WHERE id = ?").run(runId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function failRun(runId: string, message: string) {
  getDb().prepare("UPDATE runs SET status = 'failed', error = ? WHERE id = ?").run(message, runId);
}
