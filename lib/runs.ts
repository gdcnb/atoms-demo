import { getDb } from "./db";
import type { AcceptanceFlow, VerificationReport } from "./verify/spec";

export type RunKind = "plan" | "generate" | "modify" | "fix";
// 修复候选轮次上限：失败签名不变时会在 repair 路由提前停止（避免原地打转）；
// 只有失败项确实变化/减少时才允许再修一轮，最多 2 轮修复候选
export const MAX_REPAIR_ATTEMPTS = 2;

export type CandidateRecord = {
  id: string;
  run_id: string;
  project_id: string;
  kind: RunKind;
  html: string;
  instruction: string;
  flows: AcceptanceFlow[];
  attempt: number;
  status: "pending" | "passed" | "failed";
  report: VerificationReport | null;
  created_at: number;
  updated_at: number;
  base_version_id?: string | null;
  parent_candidate_id?: string | null;
  condition_id?: string | null;
  model?: string | null;
  tier?: string | null;
  strategy?: string | null;
  diagnosis?: string | null;
  outcome?: string | null;
  spec?: string | null;
};

export type FeedbackCondition = {
  id: string;
  project_id: string;
  run_id: string;
  base_version_id: string | null;
  base_candidate_id: string | null;
  instruction: string;
  flows: AcceptanceFlow[];
  baseline_report: VerificationReport | null;
  baseline_passed: number;
  baseline_total: number;
  mode: "condition" | "direct";
  direct_summary: string | null;
  created_at: number;
  updated_at: number;
};

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return raw ? (JSON.parse(String(raw)) as T) : fallback;
  } catch {
    return fallback;
  }
}

function toCandidate(row: Record<string, unknown>): CandidateRecord {
  return {
    ...(row as unknown as CandidateRecord),
    kind: row.kind as RunKind,
    flows: parseJson<AcceptanceFlow[]>(row.flows, []),
    report: parseJson<VerificationReport | null>(row.report, null),
  };
}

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

// 只中止在途的模型/修复流，不改写数据库状态；供人工验证接管时先停掉自动修复
export function abortActiveRun(runId: string) {
  const controller = activeRuns().get(runId);
  if (!controller) return false;
  controller.abort();
  return true;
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
  // 无论是生成流还是浏览器验收阶段，都立即把运行/待验收候选落为已停止，
  // 避免取消请求恰好撞上流收尾时数据库仍停在 running、页面一直 loading
  db.prepare("UPDATE runs SET status = 'failed', error = '已停止生成' WHERE id = ? AND status = 'running'").run(runId);
  db.prepare("UPDATE candidates SET status = 'failed', updated_at = ? WHERE run_id = ? AND status = 'pending'").run(Date.now(), runId);
  return "ok" as const;
}

// 服务启动时调用：上一个进程遗留的 running 任务不会再有结果
export function failRunningRuns() {
  const db = getDb();
  db.prepare("UPDATE runs SET status = 'failed', error = '服务重启，任务已中断' WHERE status = 'running'").run();
  db.prepare("UPDATE candidates SET status = 'failed', updated_at = ? WHERE status = 'pending'").run(Date.now());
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

export function saveCandidate(input: {
  runId: string;
  projectId: string;
  kind: RunKind;
  html: string;
  instruction: string;
  flows: AcceptanceFlow[];
  attempt: number;
  baseVersionId?: string | null;
  parentCandidateId?: string | null;
  conditionId?: string | null;
  model?: string | null;
  tier?: string | null;
  strategy?: string | null;
  diagnosis?: string | null;
  spec?: string | null;
}) {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb().prepare(`
    INSERT INTO candidates (
      id, run_id, project_id, kind, html, instruction, flows, attempt, status, created_at, updated_at,
      base_version_id, parent_candidate_id, condition_id, model, tier, strategy, diagnosis, spec
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, input.runId, input.projectId, input.kind, input.html, input.instruction,
    JSON.stringify(input.flows), input.attempt, now, now,
    input.baseVersionId ?? null, input.parentCandidateId ?? null, input.conditionId ?? null,
    input.model ?? null, input.tier ?? null, input.strategy ?? null, input.diagnosis ?? null,
    input.spec ?? null,
  );
  return {
    id, ...input, status: "pending" as const, report: null, created_at: now, updated_at: now,
  };
}

export function getVersionByRunId(runId: string) {
  return getDb().prepare("SELECT id, seq FROM versions WHERE run_id = ? ORDER BY seq DESC LIMIT 1").get(runId) as { id: string; seq: number } | undefined;
}

export function getCandidate(runId: string, candidateId?: string): CandidateRecord | undefined {
  const row = candidateId
    ? getDb().prepare("SELECT * FROM candidates WHERE id = ? AND run_id = ?").get(candidateId, runId)
    : getDb().prepare("SELECT * FROM candidates WHERE run_id = ? ORDER BY attempt DESC, created_at DESC LIMIT 1").get(runId);
  return row ? toCandidate(row as Record<string, unknown>) : undefined;
}

export function getCandidatesForRun(runId: string): CandidateRecord[] {
  return getDb().prepare("SELECT * FROM candidates WHERE run_id = ? ORDER BY attempt, created_at").all(runId)
    .map((row) => toCandidate(row as Record<string, unknown>));
}

export function markCandidate(id: string, status: CandidateRecord["status"], report?: VerificationReport) {
  getDb().prepare("UPDATE candidates SET status = ?, report = COALESCE(?, report), updated_at = ? WHERE id = ?")
    .run(status, report ? JSON.stringify(report) : null, Date.now(), id);
}

// 只更新候选的验收流程（定位器重绑），候选内容和状态不变
export function updateCandidateFlows(id: string, flows: AcceptanceFlow[]) {
  getDb().prepare("UPDATE candidates SET flows = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(flows), Date.now(), id);
}

// 只记录失败报告、仍保持 pending；用于“定位器先重绑一次”后再验收
export function setCandidateReport(id: string, report: VerificationReport) {
  getDb().prepare("UPDATE candidates SET report = ?, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(report), Date.now(), id);
}

// 项目当前等待验收的候选（页面刷新后据此继续验收）
export function getPendingCandidate(projectId: string): (CandidateRecord & { runKind: RunKind }) | null {
  const row = getDb().prepare(`
    SELECT c.*, r.kind AS run_kind FROM candidates c
    JOIN runs r ON r.id = c.run_id
    WHERE c.project_id = ? AND r.status = 'running' AND c.status = 'pending'
    ORDER BY c.created_at DESC, c.attempt DESC LIMIT 1
  `).get(projectId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return { ...toCandidate(row), runKind: row.run_kind as RunKind };
}

export function getOwnedRun(ownerId: string, runId: string) {
  return getDb().prepare(`
    SELECT r.id, r.project_id, r.kind, r.status, r.error, r.created_at
    FROM runs r JOIN projects p ON p.id = r.project_id
    WHERE r.id = ? AND p.owner_id = ?
  `).get(runId, ownerId) as { id: string; project_id: string; kind: RunKind; status: string; error: string | null; created_at: number } | undefined;
}

function toCondition(row: Record<string, unknown>): FeedbackCondition {
  return {
    ...(row as unknown as FeedbackCondition),
    mode: row.mode === "direct" ? "direct" : "condition",
    direct_summary: typeof row.direct_summary === "string" ? row.direct_summary : null,
    flows: parseJson<AcceptanceFlow[]>(row.flows, []),
    baseline_report: parseJson<VerificationReport | null>(row.baseline_report, null),
  };
}

export function saveFeedbackCondition(input: {
  runId: string;
  projectId: string;
  baseVersionId: string | null;
  baseCandidateId?: string | null;
  instruction: string;
  flows: AcceptanceFlow[];
  mode?: "condition" | "direct";
  directSummary?: string | null;
}) {
  const id = crypto.randomUUID();
  const now = Date.now();
  getDb().prepare(`
    INSERT INTO feedback_conditions (
      id, project_id, run_id, base_version_id, base_candidate_id, instruction, flows, mode, direct_summary, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, input.projectId, input.runId, input.baseVersionId, input.baseCandidateId ?? null,
    input.instruction, JSON.stringify(input.flows), input.mode ?? "condition", input.directSummary ?? null, now, now,
  );
  return getFeedbackCondition(id)!;
}

export function getFeedbackCondition(conditionId: string): FeedbackCondition | undefined {
  const row = getDb().prepare("SELECT * FROM feedback_conditions WHERE id = ?").get(conditionId);
  return row ? toCondition(row as Record<string, unknown>) : undefined;
}

export function getFeedbackConditionByRun(runId: string): FeedbackCondition | undefined {
  const row = getDb().prepare("SELECT * FROM feedback_conditions WHERE run_id = ? ORDER BY created_at DESC LIMIT 1").get(runId);
  return row ? toCondition(row as Record<string, unknown>) : undefined;
}

export function setFeedbackConditionBaseline(id: string, report: VerificationReport, passed: number, total: number) {
  getDb().prepare(
    "UPDATE feedback_conditions SET baseline_report = ?, baseline_passed = ?, baseline_total = ?, updated_at = ? WHERE id = ? AND mode = 'condition'",
  ).run(JSON.stringify(report), passed, total, Date.now(), id);
}

export function updateFeedbackConditionFlows(id: string, flows: AcceptanceFlow[]) {
  getDb().prepare(
    "UPDATE feedback_conditions SET flows = ?, updated_at = ? WHERE id = ? AND mode = 'condition'",
  ).run(JSON.stringify(flows), Date.now(), id);
}

// 自动核对不可用/条件无区分度时降级为直接修改：清空条件与基线，只保留用户要求和摘要
export function setFeedbackConditionDirect(id: string, summary: string) {
  getDb().prepare(
    "UPDATE feedback_conditions SET mode = 'direct', direct_summary = ?, flows = '[]', baseline_report = NULL, baseline_passed = 0, baseline_total = 0, updated_at = ? WHERE id = ?",
  ).run(summary.slice(0, 300), Date.now(), id);
}

// 未验证完就被停止的候选作为下一轮的工作草稿；失败/未改善的候选不会成为草稿
export function getWorkingDraft(projectId: string, currentVersionId: string | null): CandidateRecord | null {
  if (!currentVersionId) return null;
  const rows = getDb().prepare(`
    SELECT c.* FROM candidates c JOIN projects p ON p.id = c.project_id
    WHERE c.project_id = ? AND c.base_version_id = ? AND c.status = 'failed'
      AND c.kind IN ('modify', 'fix') AND c.created_at > COALESCE(p.draft_ignored_at, 0)
    ORDER BY c.created_at DESC LIMIT 10
  `).all(projectId, currentVersionId) as Record<string, unknown>[];
  // 草稿：还没跑出报告就被停止；或中途停止时只保存了部分检查结果（stopped=true），都继续作为下一轮起点
  const row = rows.find((item) => {
    if (item.report == null) return true;
    return parseJson<{ stopped?: boolean } | null>(item.report, null)?.stopped === true;
  });
  return row ? toCandidate(row) : null;
}

export function discardWorkingDraft(projectId: string) {
  getDb().prepare("UPDATE projects SET draft_ignored_at = ? WHERE id = ?").run(Date.now(), projectId);
}

export function setCandidateOutcome(id: string, outcome: string) {
  getDb().prepare("UPDATE candidates SET outcome = ?, updated_at = ? WHERE id = ?").run(outcome, Date.now(), id);
}

export function getCurrentVersion(projectId: string) {
  const row = getDb().prepare(`
    SELECT v.id, v.seq, v.html, vc.flows, vc.report FROM projects p
    JOIN versions v ON v.id = p.current_version_id
    LEFT JOIN version_checks vc ON vc.version_id = v.id
    WHERE p.id = ?
  `).get(projectId) as { id: string; seq: number; html: string; flows: string | null; report: string | null } | undefined;
  if (!row) return null;
  return {
    id: row.id,
    seq: row.seq,
    html: row.html,
    flows: parseJson<AcceptanceFlow[]>(row.flows, []),
    report: parseJson<VerificationReport | null>(row.report, null),
  };
}

export function getVersionChecks(versionId: string): { flows: AcceptanceFlow[]; report: VerificationReport | null } {
  const row = getDb().prepare("SELECT flows, report FROM version_checks WHERE version_id = ?").get(versionId) as
    | { flows: string; report: string | null }
    | undefined;
  if (!row) return { flows: [], report: null };
  return { flows: parseJson<AcceptanceFlow[]>(row.flows, []), report: parseJson<VerificationReport | null>(row.report, null) };
}

export function getCurrentVersionFlows(projectId: string): AcceptanceFlow[] {
  const row = getDb().prepare(`
    SELECT vc.flows FROM projects p
    JOIN version_checks vc ON vc.version_id = p.current_version_id
    WHERE p.id = ?
  `).get(projectId) as { flows: string } | undefined;
  return row ? parseJson<AcceptanceFlow[]>(row.flows, []) : [];
}

export function updateVersionReport(versionId: string, report: VerificationReport): boolean {
  const result = getDb().prepare("UPDATE version_checks SET report = ? WHERE version_id = ?")
    .run(JSON.stringify(report), versionId);
  return Number(result.changes) > 0;
}

export function saveVersion(
  projectId: string,
  runId: string,
  html: string,
  options: {
    kind?: RunKind;
    instruction?: string;
    improvedPartial?: boolean;
    manualPending?: boolean;
    checks?: { flows: AcceptanceFlow[]; report: VerificationReport };
  } = {},
) {
  const db = getDb();
  const id = crypto.randomUUID();
  const seq = nextSeq(projectId);
  const now = Date.now();
  const kind = options.kind ?? "generate";
  const baseSummary = kind === "modify"
    ? `修改：${(options.instruction ?? "").slice(0, 40)}`
    : kind === "fix"
      ? `修复：${(options.instruction ?? "").slice(0, 40)}`
      : `生成版本 ${seq}`;
  const summary = options.manualPending ? `${baseSummary}（人工验证中）` : baseSummary;
  const passed = options.checks?.report.checks.filter((c) => c.status === "passed").length ?? 0;
  const waived = options.checks?.report.checks.filter((c) => (c.status === "failed" || c.status === "skipped") && c.waived).length ?? 0;
  const pending = options.checks?.report.checks.filter((c) => !c.waived && (c.status === "failed" || (c.status === "skipped" && c.kind === "flow"))).length ?? 0;
  const verifiedText = options.manualPending
    ? "已进入人工验证：自动验收尚未完成，请在预览中手动走查后确认正常或继续修改。"
    : options.checks
      ? options.checks.report.verdict === "partial"
        ? `自动验证通过 ${passed + waived} 项，另有 ${pending} 项待人工回归确认（不阻止使用新版本），请在预览中手动走查。`
        : waived > 0
          ? passed > 0
            ? `已通过 ${passed} 项自动验收，人工确认 ${waived} 项。`
            : `已人工确认 ${waived} 项验收。`
          : `已通过 ${passed} 项自动验收。`
      : "";
  const improvedText = options.improvedPartial ? "目标问题有改善，但仍有未完成项。" : "";
  const message = options.manualPending
    ? `${kind === "modify" ? "已根据要求修改" : kind === "fix" ? "已修复报错" : "已生成"}并保存版本 ${seq}（人工验证中）。请在右侧预览中手动走查，确认正常或继续反馈修改。`
    : kind === "modify"
      ? `已根据要求修改并生成版本 ${seq}，可以在右侧预览。${improvedText}${verifiedText}`
      : kind === "fix"
        ? `已修复报错并生成版本 ${seq}，可以在右侧预览。${verifiedText}`
        : `已生成版本 ${seq}，可以在右侧试用。${verifiedText}`;
  db.exec("BEGIN");
  try {
    db.prepare("INSERT INTO versions (id, project_id, seq, run_id, html, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, projectId, seq, runId, html, summary, now);
    if (options.checks) {
      db.prepare("INSERT INTO version_checks (version_id, flows, report, created_at) VALUES (?, ?, ?, ?)")
        .run(id, JSON.stringify(options.checks.flows), JSON.stringify(options.checks.report), now);
    }
    db.prepare("UPDATE projects SET current_version_id = ?, status = 'ready' WHERE id = ?").run(id, projectId);
    db.prepare("INSERT INTO messages (id, project_id, role, content, created_at) VALUES (?, ?, 'assistant', ?, ?)")
      .run(crypto.randomUUID(), projectId, message, now);
    db.prepare("UPDATE runs SET status = 'succeeded', error = NULL WHERE id = ?").run(runId);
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
    // 回滚得到的版本沿用来源版本的验收流程和结果，不重新调用模型
    db.prepare("INSERT INTO version_checks (version_id, flows, report, created_at) SELECT ?, flows, report, ? FROM version_checks WHERE version_id = ?")
      .run(id, now, target.id);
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
  const db = getDb();
  // 已被人工验证/正常保存为 succeeded 的任务不再被迟到的生成/修复异常覆盖
  db.prepare("UPDATE runs SET status = 'failed', error = ? WHERE id = ? AND status = 'running'").run(message, runId);
  db.prepare("UPDATE candidates SET status = 'failed', updated_at = ? WHERE run_id = ? AND status = 'pending'").run(Date.now(), runId);
}

export function succeedRun(runId: string) {
  getDb().prepare("UPDATE runs SET status = 'succeeded' WHERE id = ?").run(runId);
}
