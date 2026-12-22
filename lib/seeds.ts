import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "./db";

const SEEDS = [
  { slug: "ledger", title: "记账本", description: "记录收支并统计总额", prompt: "做一个记账应用，可以添加、删除支出并统计总额" },
  { slug: "pomodoro", title: "番茄钟", description: "25 分钟倒计时和任务清单", prompt: "做一个番茄钟，带任务清单" },
  { slug: "habit", title: "习惯打卡", description: "每天打卡并统计连续天数", prompt: "做一个习惯打卡工具，按天记录" },
] as const;

export function listSeeds() {
  return SEEDS.map(({ slug, title, description, prompt }) => ({ slug, title, description, prompt }));
}

// 每位访客每个预置项目一份副本，重复打开复用同一份
export function copySeed(ownerId: string, slug: string) {
  const seed = SEEDS.find((s) => s.slug === slug);
  if (!seed) return null;
  const db = getDb();
  const existing = db
    .prepare("SELECT project_id FROM seed_copies WHERE owner_id = ? AND slug = ?")
    .get(ownerId, slug) as { project_id: string } | undefined;
  if (existing && db.prepare("SELECT 1 FROM projects WHERE id = ? AND owner_id = ?").get(existing.project_id, ownerId)) {
    return existing.project_id;
  }

  const html = readFileSync(join(process.cwd(), "seeds", `${seed.slug}.html`), "utf8");
  const id = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  const now = Date.now();
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO projects (id, owner_id, title, status, current_version_id, created_at) VALUES (?, ?, ?, 'ready', ?, ?)")
      .run(id, ownerId, seed.title, versionId, now);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)")
      .run(crypto.randomUUID(), id, seed.prompt, now);
    db.prepare("INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, 1, NULL, ?, ?, ?)")
      .run(versionId, id, html, "预置示例", now);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)")
      .run(crypto.randomUUID(), id, "这是预置的示例应用，可以直接试用，也可以让我修改。", now);
    db.prepare(
      "INSERT INTO seed_copies (owner_id, slug, project_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(owner_id, slug) DO UPDATE SET project_id = excluded.project_id, created_at = excluded.created_at",
    ).run(ownerId, slug, id, now);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return id;
}
