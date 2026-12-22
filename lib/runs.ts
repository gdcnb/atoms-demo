import { getDb } from "./db";

export type RunKind = "plan" | "generate" | "modify" | "fix";

const globalForRuns = globalThis as unknown as { activeRuns?: Map<string, AbortController> };
const activeRuns = () => (globalForRuns.activeRuns ??= new Map());

export function registerRun(runId: string) {
  const controller = new AbortController();
  activeRuns().set(runId, controller);
  return controller;
}

export function unregisterRun(runId: string) {
  activeRuns().delete(runId);
}

export function cancelRun(ownerId: string, runId: string) {
  const db = getDb();
  const row = db.prepare(
    "SELECT r.status FROM runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.owner_id = ?",
  ).get(runId, ownerId) as { status: string } | undefined;
  if (!row) return "not_found" as const;
  if (row.status !== "running") return "done" as const;
  const controller = activeRuns().get(runId);
  if (controller) controller.abort();
  else db.prepare("UPDATE runs SET status = 'failed', error = '已停止生成' WHERE id = ?").run(runId);
  return "ok" as const;
}

// 服务启动时调用：上一个进程遗留的 running 任务不会再有结果
export function failRunningRuns() {
  getDb().prepare("UPDATE runs SET status = 'failed', error = '服务重启，任务已中断' WHERE status = 'running'").run();
}

export function startRun(ownerId: string, projectId: string, kind: RunKind = "generate", userMessage?: string) {
  const db = getDb();
  // 超过 10 分钟仍是 running 的视为进程中断遗留
  db.prepare("UPDATE runs SET status = 'failed' WHERE status = 'running' AND created_at < ?").run(Date.now() - 600_000);
  const busy = db.prepare(
    "SELECT 1 FROM runs r JOIN projects p ON p.id = r.project_id WHERE p.owner_id = ? AND r.status = 'running'",
  ).get(ownerId);
  if (busy) return null;
  const id = crypto.randomUUID();
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO runs (id, project_id, kind, status, created_at) VALUES (?, ?, ?, 'running', ?)")
      .run(id, projectId, kind, now);
    if (userMessage) {
      db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
        .run(crypto.randomUUID(), projectId, userMessage, now);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return id;
}

export function updateRunSteps(runId: string, steps: unknown[]) {
  getDb().prepare("UPDATE runs SET steps = ? WHERE id = ?").run(JSON.stringify(steps), runId);
}

export function addMessage(projectId: string, role: "user" | "assistant", content: string) {
  getDb()
    .prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(crypto.randomUUID(), projectId, role, content, Date.now());
}

const nextSeq = (projectId: string) =>
  (getDb().prepare("SELECT COALESCE(MAX(seq), 0) + 1 seq FROM versions WHERE project_id = ?").get(projectId) as { seq: number }).seq;

export function saveVersion(
  projectId: string,
  runId: string,
  html: string,
  options: { kind?: RunKind; instruction?: string } = {},
) {
  const db = getDb();
  const id = crypto.randomUUID();
  const seq = nextSeq(projectId);
  const now = Date.now();
  const kind = options.kind ?? "generate";
  const summary = kind === "modify"
    ? `修改：${(options.instruction ?? "").slice(0, 40)}`
    : kind === "fix"
      ? `修复：${(options.instruction ?? "").slice(0, 40)}`
      : `生成版本 ${seq}`;
  const message = kind === "modify"
    ? `已根据要求修改并生成版本 ${seq}，可以在右侧预览。`
    : kind === "fix"
      ? `已修复报错并生成版本 ${seq}，可以在右侧预览。`
      : `已生成版本 ${seq}，可以在右侧试用。`;
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, seq, runId, html, summary, now);
    db.prepare("UPDATE projects SET current_version_id = ?, status = 'ready' WHERE id = ?").run(id, projectId);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)")
      .run(crypto.randomUUID(), projectId, message, now);
    db.prepare("UPDATE runs SET status = 'succeeded' WHERE id = ?").run(runId);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { id, seq };
}

// 回滚 = 把旧版本的内容复制成一个新版本，旧版本保持不变
export function rollbackVersion(ownerId: string, projectId: string, versionId: string) {
  const db = getDb();
  const project = db.prepare("SELECT id FROM projects WHERE id = ? AND owner_id = ?").get(projectId, ownerId);
  if (!project) return { error: "not_found" as const };
  const target = db
    .prepare("SELECT id, seq, html FROM versions WHERE id = ? AND project_id = ?")
    .get(versionId, projectId) as { id: string; seq: number; html: string } | undefined;
  if (!target) return { error: "not_found" as const };
  const busy = db.prepare("SELECT 1 FROM runs WHERE project_id = ? AND status = 'running'").get(projectId);
  if (busy) return { error: "busy" as const };

  const id = crypto.randomUUID();
  const seq = nextSeq(projectId);
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, ?, NULL, ?, ?, ?)")
      .run(id, projectId, seq, target.html, `回滚自版本 ${target.seq}`, now);
    db.prepare("UPDATE projects SET current_version_id = ?, status = 'ready' WHERE id = ?").run(id, projectId);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)")
      .run(crypto.randomUUID(), projectId, `已回滚到版本 ${target.seq}，当前为版本 ${seq}。`, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { version: { id, seq } };
}

export function failRun(runId: string, message: string) {
  getDb().prepare("UPDATE runs SET status = 'failed', error = ? WHERE id = ?").run(message, runId);
}

export function succeedRun(runId: string) {
  getDb().prepare("UPDATE runs SET status = 'succeeded' WHERE id = ?").run(runId);
}
