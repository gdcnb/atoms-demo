// 用法：node scripts/diag.mjs [数据库路径]。列出最近任务，并导出最近 5 个版本的 HTML
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(process.argv[2] || process.env.DB_PATH || "/var/lib/atoms/data.db", { readOnly: true });
const time = (t) => new Date(t + 8 * 3600_000).toISOString().slice(5, 19).replace("T", " ");
for (const r of db.prepare("SELECT r.*, p.title FROM runs r JOIN projects p ON p.id = r.project_id ORDER BY r.created_at DESC LIMIT 15").all())
  console.log(time(r.created_at), r.kind, r.status, r.title, r.error ?? "");
mkdirSync("/tmp/atoms-diag", { recursive: true });
for (const v of db.prepare("SELECT v.*, p.title FROM versions v JOIN projects p ON p.id = v.project_id ORDER BY v.created_at DESC LIMIT 5").all()) {
  const file = `/tmp/atoms-diag/${v.project_id.slice(0, 8)}-v${v.seq}.html`;
  writeFileSync(file, v.html);
  console.log(file, v.title, v.summary);
}
