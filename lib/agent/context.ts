import { getDb } from "../db";
import { conditionProgress, describeStep, reportFailureSummary, type AcceptanceFlow, type VerificationReport } from "../verify/spec";
import { summarizeDiff } from "./diff";
import { clipAttemptLedger } from "./ledger";

type CandidateRow = {
  id: string;
  run_id: string;
  project_id: string;
  kind: string;
  html: string;
  instruction: string;
  attempt: number;
  status: string;
  report: string | null;
  base_version_id: string | null;
  parent_candidate_id: string | null;
  condition_id: string | null;
  model: string | null;
  tier: string | null;
  strategy: string | null;
  diagnosis: string | null;
  outcome: string | null;
  created_at: number;
};

type ConditionRow = {
  id: string;
  flows: string;
  baseline_passed: number;
  baseline_total: number;
  baseline_report: string | null;
};

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return raw ? (JSON.parse(String(raw)) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function conditionFailureSummary(report: VerificationReport | null | undefined, flows: AcceptanceFlow[], maxLength = 1000): string {
  if (!report) return "";
  const ids = new Set(flows.flatMap((flow) => [flow.id, `flow-${flow.id}`]));
  const filtered = {
    ...report,
    checks: report.checks.filter((check) => (check.flowId && flows.some((flow) => flow.id === check.flowId)) || ids.has(check.id)),
  };
  if (!filtered.checks.some((check) => check.status === "failed")) return "";
  return reportFailureSummary(filtered, maxLength);
}

// 无法生成客观验收条件的视觉/样式类反馈：直接修改时给模型的明确上下文
export function formatDirectModificationContext(instruction: string, summary?: string | null): string {
  return [
    "【本次修改方式：直接按用户描述修改（无法自动生成客观核对条件）】",
    `用户反馈：${instruction}`,
    summary && summary.trim() && summary.trim() !== instruction.trim() ? `修改摘要：${summary.trim()}` : "",
    "请直接修改 HTML 实现用户期望的样式/视觉效果，并保持其他功能、界面、交互和数据键不变；不要修改无关功能。",
  ].filter(Boolean).join("\n");
}

export function formatConditionContext(input: {
  flows: AcceptanceFlow[];
  baselinePassed?: number | null;
  baselineTotal?: number | null;
  currentPassed?: number | null;
  currentTotal?: number | null;
  failureSummary?: string;
}): string {
  if (!input.flows.length) return "";
  const lines: string[] = ["【本次反馈的目标条件（断言冻结，修改过程中不得放宽）】"];
  for (const flow of input.flows) {
    const steps = flow.steps.map((step, index) => `${index + 1}. ${describeStep(step)}`).join("；");
    lines.push(`- ${flow.title}：${steps}`);
  }
  const total = input.baselineTotal ?? input.flows.reduce((sum, flow) => sum + Math.max(1, flow.steps.filter((step) => step.act.startsWith("expect")).length), 0);
  if (input.baselinePassed !== undefined && input.baselinePassed !== null) {
    lines.push(`- 修改前当前版本满足：${input.baselinePassed}/${total} 项`);
  }
  if (input.currentPassed !== undefined && input.currentPassed !== null) {
    lines.push(`- 当前候选满足：${input.currentPassed}/${input.currentTotal ?? total} 项`);
  }
  if (input.failureSummary) {
    lines.push(`- 当前未满足原因与诊断：\n${input.failureSummary}`);
  }
  return lines.join("\n");
}

export function buildDraftContext(currentHtml: string, draftHtml: string, instruction?: string): string {
  if (draftHtml === currentHtml) return "";
  return [
    "【工作草稿说明】",
    "下面给出的 HTML 是上一轮尚未完成验收就被停止的草稿（不是已保存版本）。请基于这份草稿继续修复，保留其中合理的进展；当前已保存版本只作为对比基线。",
    instruction ? `草稿上一轮要求：${instruction.slice(0, 160)}` : "",
    "草稿相对当前已保存版本的改动摘要：",
    summarizeDiff(currentHtml, draftHtml, 1400),
  ].filter(Boolean).join("\n");
}

// 跨轮尝试账本：最近几次候选各自的条件进度、根因假设、改动摘要与结果；只带摘要，不带完整历史代码
export function buildAttemptLedger(projectId: string, options: { limit?: number; excludeCandidateId?: string; maxChars?: number } = {}): string {
  const db = getDb();
  const limit = Math.max(1, Math.min(options.limit ?? 5, 8));
  const rows = db.prepare(`
    SELECT * FROM candidates WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
  `).all(projectId, limit + 1) as unknown as CandidateRow[];
  const selected = rows.filter((row) => row.id !== options.excludeCandidateId).slice(0, limit).reverse();
  if (!selected.length) return "";
  const blocks: string[] = [];
  for (const row of selected) {
    const report = parseJson<VerificationReport | null>(row.report, null);
    let condition: ConditionRow | undefined;
    if (row.condition_id) {
      condition = db.prepare("SELECT id, flows, baseline_passed, baseline_total, baseline_report FROM feedback_conditions WHERE id = ?")
        .get(row.condition_id) as unknown as ConditionRow | undefined;
    }
    const conditionFlows = condition ? parseJson<AcceptanceFlow[]>(condition.flows, []) : [];
    const progress = conditionFlows.length && report ? conditionProgress(conditionFlows, report) : null;
    const parent = row.parent_candidate_id
      ? db.prepare("SELECT html FROM candidates WHERE id = ?").get(row.parent_candidate_id) as { html: string } | undefined
      : undefined;
    const baseVersion = row.base_version_id
      ? db.prepare("SELECT html FROM versions WHERE id = ?").get(row.base_version_id) as { html: string } | undefined
      : undefined;
    const baseHtml = parent?.html ?? baseVersion?.html ?? "";
    const diff = baseHtml ? summarizeDiff(baseHtml, row.html, 700) : "（无基线 HTML）";
    const failure = conditionFlows.length && report
      ? conditionFailureSummary(report, conditionFlows, 280)
      : report ? reportFailureSummary(report, 280) : "";
    const outcome = row.outcome || (row.status === "passed" ? "已保存版本" : row.status === "pending" ? "待验收" : row.report ? "未保存" : "草稿/未验证");
    const lines = [
      `尝试 ${row.attempt + 1}｜用户要求：${row.instruction.slice(0, 90) || "（初始版本）"}｜策略：${row.strategy || "默认"}｜模型：${row.tier === "strong" ? "增强" : "默认"}${row.model ? `(${row.model})` : ""}｜结果：${outcome}${report ? `（${report.verdict}${progress ? `，条件 ${progress.passed}/${progress.total}` : ""}）` : ""}`,
      `  根因假设/依据：${(row.diagnosis || "未提供").slice(0, 320)}`,
      `  改动摘要：${diff.replace(/\n/g, " / ").slice(0, 700)}`,
    ];
    if (failure) lines.push(`  未满足项：${failure.replace(/\n/g, " ").slice(0, 320)}`);
    blocks.push(lines.join("\n"));
  }
  const text = clipAttemptLedger(blocks.join("\n"), options.maxChars ?? 6000);
  return `【最近尝试摘要（用于避免重复失败改法，不要照抄旧代码）】\n${text}`;
}
