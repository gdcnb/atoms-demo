import { getDb } from "./db";

// 限额可用环境变量覆盖（本地开发/演示可调高，线上保持默认值）
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};
const PER_OWNER = limit("LIMIT_PER_OWNER", 20);
const PER_IP = limit("LIMIT_PER_IP", 40);
const TOTAL = limit("LIMIT_TOTAL", 200);
const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); // 北京时间
export const MAX_RUN_TOKENS = () => limit("MAX_RUN_TOKENS", 200_000);

// 调用模型前先占一次额度（重试也计）。同步执行，单进程内不会超发
export function reserveCall(ownerId: string, ip: string, runId: string) {
  const db = getDb();
  const day = today();
  const row = db.prepare(
    "SELECT COUNT(*) total, COALESCE(SUM(owner_id = ?), 0) mine, COALESCE(SUM(ip = ?), 0) net FROM usage_log WHERE day = ?",
  ).get(ownerId, ip, day) as { total: number; mine: number; net: number };
  if (row.mine >= PER_OWNER || row.net >= PER_IP) throw new Error("今天的生成次数已用完，请明天再试");
  if (row.total >= TOTAL) throw new Error("今天的体验名额已用完，请明天再试");
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO usage_log (id, day, owner_id, ip, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, day, ownerId, ip, runId, Date.now());
  return id;
}

export function recordUsage(id: string, prompt: number, completion: number, ms: number, model?: string, tier?: string) {
  getDb().prepare("UPDATE usage_log SET prompt_tokens = ?, completion_tokens = ?, duration_ms = ?, model = COALESCE(?, model), tier = COALESCE(?, tier) WHERE id = ?")
    .run(prompt, completion, ms, model ?? null, tier ?? null, id);
}

export function runTokensUsed(runId: string): number {
  const row = getDb().prepare(
    "SELECT COALESCE(SUM(COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0)), 0) AS total FROM usage_log WHERE run_id = ?",
  ).get(runId) as { total: number };
  return Number(row?.total ?? 0);
}

// 每轮用户反馈的累计 token 预算：每次调用前检查，超过上限就不再发起新的模型调用
export function assertRunBudget(runId: string) {
  const used = runTokensUsed(runId);
  const max = MAX_RUN_TOKENS();
  if (used >= max) {
    throw new Error(`本轮模型调用 token 预算已用完（${used}/${max}），已停止并保留当前版本`);
  }
}
