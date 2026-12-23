// 验收流程的共享结构：模型编译、服务端校验、浏览器执行器与界面都用这一份定义

export const MAX_FLOWS = 6;
export const MAX_STEPS = 14;

export type Locator = {
  css?: string;
  text?: string;
  role?: string;
  placeholder?: string;
  label?: string;
  testId?: string;
  nth?: number;
};

export type VerifyStep =
  | { act: "fill"; target: Locator; value: string }
  | { act: "click"; target: Locator }
  | { act: "press"; key: string; target?: Locator }
  | { act: "select"; target: Locator; value: string }
  | { act: "expectVisible"; target: Locator }
  | { act: "expectHidden"; target: Locator }
  | { act: "expectText"; target?: Locator; contains: string }
  | { act: "expectCount"; target: Locator; equals?: number; min?: number; max?: number }
  | { act: "reload" };

export type FlowSource = "core" | "existing" | "added";

export type AcceptanceFlow = {
  id: string;
  title: string;
  criterion?: string;
  steps: VerifyStep[];
  // core=首次生成；existing=修改前已有的回归流程；added=本次修改新增的流程
  source?: FlowSource;
};

export type RemovedFlow = {
  id: string;
  reason: string;
  quote: string;
};

export type CompileResult = {
  flows: AcceptanceFlow[];
  removed: RemovedFlow[];
  compiled: boolean;
  note?: string;
};

export type FailureCode = "target" | "overlay" | "assertion" | "app-error" | "timeout" | "verifier" | "unknown";

export type VerificationCheck = {
  id: string;
  title: string;
  kind: "generic" | "flow" | "infra";
  criterion?: string;
  flowId?: string;
  status: "running" | "passed" | "failed" | "skipped";
  detail?: string;
  errors?: string[];
  // 失败归因：target/overlay 先修流程；assertion 先确认是否漏操作；verifier 表示疑似验收器误判
  code?: FailureCode;
  // 用户手动验证后确认“没问题”而关闭的自动失败项；保留原始失败原因
  waived?: { at: number; note?: string };
};

export type Verdict = "passed" | "partial" | "blocked";

export type VerificationReport = {
  ok: boolean;
  verdict: Verdict;
  durationMs: number;
  flowsCount: number;
  checks: VerificationCheck[];
  note?: string;
};

const ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
const int = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

// 把模型给的宽松对象收窄成合法定位器，非法时返回 null
export function normalizeLocator(value: unknown): Locator | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const locator: Locator = {};
  const fields: [keyof Omit<Locator, "nth">, number][] = [
    ["css", 200],
    ["text", 120],
    ["role", 40],
    ["placeholder", 80],
    ["label", 80],
    ["testId", 80],
  ];
  for (const [key, max] of fields) {
    if (source[key] === undefined) continue;
    const v = text(source[key], max);
    if (!v) return null;
    if (key === "css" && /:contains|:has-text|:first-child|:last-child|:nth-child|:nth-of-type|:eq\b|:text\b|>>/i.test(v)) return null;
    locator[key] = v;
  }
  if (source.nth !== undefined) {
    if (!int(source.nth, 0, 30)) return null;
    locator.nth = source.nth as number;
  }
  return Object.keys(locator).length ? locator : null;
}

export function normalizeStep(value: unknown): VerifyStep | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const act = source.act;
  switch (act) {
    case "fill": {
      const target = normalizeLocator(source.target);
      if (!target || typeof source.value !== "string" || source.value.length > 500) return null;
      return { act, target, value: source.value };
    }
    case "click": {
      const target = normalizeLocator(source.target);
      return target ? { act, target } : null;
    }
    case "press": {
      const key = text(source.key, 20);
      const target = source.target == null ? undefined : normalizeLocator(source.target);
      if (!key || (source.target != null && !target)) return null;
      return target ? { act, key, target } : { act, key };
    }
    case "select": {
      const target = normalizeLocator(source.target);
      const val = text(source.value, 200);
      return target && val ? { act, target, value: val } : null;
    }
    case "expectVisible":
    case "expectHidden": {
      const target = normalizeLocator(source.target);
      return target ? { act, target } : null;
    }
    case "expectText": {
      const contains = text(source.contains, 200);
      const target = source.target == null ? undefined : normalizeLocator(source.target);
      if (!contains || (source.target != null && !target)) return null;
      return target ? { act, target, contains } : { act, contains };
    }
    case "expectCount": {
      const target = normalizeLocator(source.target);
      if (!target) return null;
      const next: Extract<VerifyStep, { act: "expectCount" }> = { act, target };
      let any = false;
      for (const key of ["equals", "min", "max"] as const) {
        if (source[key] === undefined) continue;
        if (!int(source[key], 0, 1000)) return null;
        next[key] = source[key] as number;
        any = true;
      }
      return any ? next : null;
    }
    case "reload":
      return { act: "reload" };
    default:
      return null;
  }
}

export function normalizeFlows(value: unknown): { flows: AcceptanceFlow[] } | { error: string } {
  if (!Array.isArray(value)) return { error: "验收流程必须是数组" };
  if (value.length > MAX_FLOWS) return { error: `验收流程最多 ${MAX_FLOWS} 条` };
  const flows: AcceptanceFlow[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") return { error: "验收流程格式不对" };
    const source = item as Record<string, unknown>;
    const id = typeof source.id === "string" ? source.id.trim() : "";
    if (!ID_RE.test(id)) return { error: "验收流程缺少合法的 id" };
    if (ids.has(id)) return { error: `验收流程 id 重复：${id}` };
    ids.add(id);
    const title = text(source.title, 80);
    if (!title) return { error: `流程 ${id} 缺少标题` };
    const criterion = source.criterion === undefined ? undefined : text(source.criterion, 200);
    if (source.criterion !== undefined && !criterion) return { error: `流程 ${id} 的验收标准不合法` };
    const flowSource = source.source === "core" || source.source === "existing" || source.source === "added" ? source.source : undefined;
    if (!Array.isArray(source.steps) || !source.steps.length) return { error: `流程 ${id} 没有操作步骤` };
    if (source.steps.length > MAX_STEPS) return { error: `流程 ${id} 步骤超过 ${MAX_STEPS} 步` };
    const steps: VerifyStep[] = [];
    for (const rawStep of source.steps) {
      const step = normalizeStep(rawStep);
      if (!step) return { error: `流程 ${id} 有无法识别的步骤` };
      steps.push(step);
    }
    flows.push({ id, title, ...(criterion ? { criterion } : {}), ...(flowSource ? { source: flowSource } : {}), steps });
  }
  return { flows };
}

// 从模型输出里找出所有成对的 JSON 对象：兼容代码块、前后说明，以及说明里带花括号的情况
export function extractJsonObjects(raw: string): unknown[] {
  const candidates = [raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1], raw].filter((v): v is string => Boolean(v));
  const results: unknown[] = [];
  for (const source of candidates) {
    let i = 0;
    while (i < source.length && results.length < 6) {
      const start = source.indexOf("{", i);
      if (start < 0) break;
      let depth = 0;
      let inString = false;
      let escaped = false;
      let end = -1;
      for (let j = start; j < source.length; j++) {
        const ch = source[j];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') inString = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) { end = j; break; }
        }
      }
      if (end < 0) break;
      try {
        results.push(JSON.parse(source.slice(start, end + 1)));
      } catch {}
      i = end + 1;
    }
    if (results.length) break;
  }
  return results;
}

const compact = (value: string) => value.replace(/\s+/g, "").replace(/[“”"'「」『』]/g, "");

export function instructionContains(instruction: string, quote: string) {
  const q = compact(quote);
  return q.length >= 2 && compact(instruction).includes(q);
}

// 保留的流程只允许改定位器，不允许改操作顺序、输入和断言；要改必须显式移除并引用指令原话
export function flowSignature(flow: AcceptanceFlow) {
  return JSON.stringify(flow.steps.map((step) => {
    switch (step.act) {
      case "fill":
      case "select":
        return [step.act, step.value];
      case "press":
        return [step.act, step.key];
      case "expectText":
        return [step.act, step.contains];
      case "expectCount":
        return [step.act, step.equals ?? null, step.min ?? null, step.max ?? null];
      default:
        return [step.act];
    }
  }));
}

export function parseCompileOutput(
  raw: string,
  options: { mode: "generate" | "modify" | "fix"; previous: AcceptanceFlow[]; instruction: string },
): { flows: AcceptanceFlow[]; removed: RemovedFlow[] } | { error: string } {
  const objects = extractJsonObjects(raw);
  if (!objects.length) return { error: "输出不是合法 JSON" };
  let lastError = "输出不是合法的验收流程 JSON";
  for (const parsed of objects) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const result = validateCompileResult(parsed as Record<string, unknown>, options);
    if ("flows" in result) return result;
    lastError = result.error;
  }
  return { error: lastError };
}

function validateCompileResult(
  source: Record<string, unknown>,
  options: { mode: "generate" | "modify" | "fix"; previous: AcceptanceFlow[]; instruction: string },
): { flows: AcceptanceFlow[]; removed: RemovedFlow[] } | { error: string } {
  const normalized = normalizeFlows(source.flows);
  if ("error" in normalized) return normalized;
  const flows = normalized.flows;

  const removed: RemovedFlow[] = [];
  if (source.removed !== undefined) {
    if (!Array.isArray(source.removed)) return { error: "removed 必须是数组" };
    for (const rawItem of source.removed) {
      if (!rawItem || typeof rawItem !== "object") return { error: "removed 格式不对" };
      const item = rawItem as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id.trim() : "";
      const reason = text(item.reason, 160);
      const quote = text(item.quote, 120);
      if (!id || !reason || !quote) return { error: "removed 需要 id、reason 和 quote" };
      removed.push({ id, reason, quote });
    }
  }

  if (!flows.length) return { error: "至少需要一条验收流程" };

  const nextById = new Map(flows.map((f) => [f.id, f]));
  const removedById = new Map(removed.map((r) => [r.id, r]));
  for (const prev of options.previous) {
    const next = nextById.get(prev.id);
    if (next) {
      if (flowSignature(next) !== flowSignature(prev)) {
        return { error: `流程 ${prev.id} 的预期结果被改动；需求改变时请移除旧流程并新增新 id 的流程` };
      }
      // 标题和标准沿用旧值，保证同一 id 的含义不变
      next.title = prev.title;
      next.criterion = prev.criterion;
      continue;
    }
    if (options.mode === "fix") return { error: `修复时不能删除已有流程 ${prev.id}` };
    if (options.mode === "generate") continue;
    const removal = removedById.get(prev.id);
    if (!removal) return { error: `流程 ${prev.id} 被删除但没有在 removed 中说明原因` };
    if (!instructionContains(options.instruction, removal.quote)) {
      return { error: `移除流程 ${prev.id} 的 quote 必须来自本次修改要求原话` };
    }
  }
  return { flows, removed };
}

// 验收流程修正：只允许补充操作（如进入订单/埋点视图）和改定位器，
// 原有每一步操作/输入/断言都必须按顺序保留，且不能新增断言，防止把测试改松。
function coreStepKey(step: VerifyStep): string {
  switch (step.act) {
    case "fill": return `fill:${step.value}`;
    case "select": return `select:${step.value}`;
    case "press": return `press:${step.key}`;
    case "expectText": return `expectText:${step.contains}`;
    case "expectCount": return `expectCount:${step.equals ?? ""}:${step.min ?? ""}:${step.max ?? ""}`;
    case "click": return "click";
    case "expectVisible": return "expectVisible";
    case "expectHidden": return "expectHidden";
    case "reload": return "reload";
  }
}

export function parseReviewOutput(raw: string, previous: AcceptanceFlow[]): { flows: AcceptanceFlow[] } | { error: string } {
  const objects = extractJsonObjects(raw);
  if (!objects.length) return { error: "输出不是合法 JSON" };
  let lastError = "输出不是合法的验收流程 JSON";
  for (const parsed of objects) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const source = parsed as Record<string, unknown>;
    if (Array.isArray(source.removed) && source.removed.length) {
      lastError = "修正验收流程时不能移除流程";
      continue;
    }
    const normalized = normalizeFlows(source.flows);
    if ("error" in normalized) { lastError = normalized.error; continue; }
    const flows = normalized.flows;
    if (flows.length !== previous.length) { lastError = "修正验收流程时不能增删流程"; continue; }
    let ok = true;
    for (const prev of previous) {
      const next = flows.find((f) => f.id === prev.id);
      if (!next) { lastError = `缺少流程 ${prev.id}`; ok = false; break; }
      next.title = prev.title;
      next.criterion = prev.criterion;
      let j = 0;
      const required = prev.steps.map(coreStepKey);
      for (const step of next.steps) {
        if (j < required.length && coreStepKey(step) === required[j]) {
          j++;
          continue;
        }
        // 新增的步骤只能是操作，不能是新的断言
        if (step.act.startsWith("expect")) {
          lastError = `流程 ${prev.id} 不能新增断言或改写原有断言，只能补充操作步骤或更新定位器`;
          ok = false;
          break;
        }
      }
      if (!ok) break;
      if (j !== required.length) {
        lastError = `流程 ${prev.id} 的原操作/断言必须按原顺序保留，不能删除或改写`;
        ok = false;
        break;
      }
    }
    if (ok) return { flows };
  }
  return { error: lastError };
}

// 三级结论：硬检查（通用运行检查）全过且至少一条流程通过才可用；
// 全部流程通过=完整通过，部分流程失败=可用但有未通过项，硬检查失败或无流程通过=不可用
export function computeVerdict(checks: VerificationCheck[]): Verdict {
  const openFailed = (c: VerificationCheck) => c.status === "failed" && !c.waived;
  if (checks.some((c) => c.kind === "generic" && openFailed(c))) return "blocked";
  if (checks.some((c) => c.kind === "infra" && openFailed(c))) return "blocked";
  const flows = checks.filter((c) => c.kind === "flow");
  const flowPassed = flows.some((c) => c.status === "passed" || (c.status === "failed" && Boolean(c.waived)));
  const flowFailed = flows.some(openFailed);
  if (flowFailed && !flowPassed) return "blocked";
  if (checks.some(openFailed)) return flowPassed ? "partial" : "blocked";
  if (flows.length && !flowPassed) return "blocked";
  return "passed";
}

// 修改/修复时，原有回归流程失败不允许替换当前版本；本次新增流程失败可先交付为“有未通过项”
export function hasRegressionFailure(report: VerificationReport, flows: AcceptanceFlow[]): boolean {
  const existing = new Set(flows.filter((f) => f.source === "existing").map((f) => f.id));
  if (!existing.size) return false;
  return report.checks.some((c) => c.kind === "flow" && c.status === "failed" && !c.waived && c.flowId && existing.has(c.flowId));
}

export function sanitizeVerificationReport(value: unknown): VerificationReport | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  if (!Array.isArray(source.checks) || source.checks.length === 0 || source.checks.length > 60) return null;
  const checks: VerificationCheck[] = [];
  for (const raw of source.checks) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    const id = text(item.id, 80);
    const title = text(item.title, 120);
    const kind = item.kind === "flow" || item.kind === "infra" || item.kind === "generic" ? item.kind : "generic";
    const status = item.status === "passed" || item.status === "failed" || item.status === "skipped" ? item.status : null;
    if (!id || !title || !status) return null;
    const criterion = item.criterion === undefined ? undefined : text(item.criterion, 200);
    const flowId = item.flowId === undefined ? undefined : text(item.flowId, 80);
    const detail = item.detail === undefined ? undefined : typeof item.detail === "string" ? item.detail.slice(0, 1000) : undefined;
    const errors = Array.isArray(item.errors)
      ? item.errors.filter((e): e is string => typeof e === "string").slice(0, 5).map((e) => e.slice(0, 300))
      : undefined;
    const code = item.code === "target" || item.code === "overlay" || item.code === "assertion" || item.code === "app-error" || item.code === "timeout" || item.code === "verifier"
      ? item.code
      : undefined;
    const rawWaived = item.waived && typeof item.waived === "object" ? (item.waived as Record<string, unknown>) : null;
    const waived = rawWaived && typeof rawWaived.at === "number" && Number.isFinite(rawWaived.at)
      ? { at: Math.round(rawWaived.at), ...(typeof rawWaived.note === "string" && rawWaived.note.trim() ? { note: rawWaived.note.slice(0, 200) } : {}) }
      : undefined;
    checks.push({
      id, title, kind, status,
      ...(criterion ? { criterion } : {}),
      ...(flowId ? { flowId } : {}),
      ...(detail ? { detail } : {}),
      ...(errors?.length ? { errors } : {}),
      ...(code ? { code } : {}),
      ...(waived ? { waived } : {}),
    });
  }
  const verdict = computeVerdict(checks);
  return {
    ok: verdict === "passed",
    verdict,
    durationMs: typeof source.durationMs === "number" && Number.isFinite(source.durationMs) ? Math.max(0, Math.round(source.durationMs)) : 0,
    flowsCount: typeof source.flowsCount === "number" && Number.isInteger(source.flowsCount) ? Math.min(MAX_FLOWS, Math.max(0, source.flowsCount)) : 0,
    checks,
    ...(typeof source.note === "string" && source.note.trim() ? { note: source.note.slice(0, 300) } : {}),
  };
}

// 人工关闭某些失败项：保留原始失败信息，只在服务端写入 waived 并重算结论
export function applyWaivers(report: VerificationReport, checkIds: string[], at = Date.now()): VerificationReport {
  const wanted = new Set(checkIds.filter((id) => typeof id === "string" && id));
  if (!wanted.size) return report;
  const checks = report.checks.map((check) => (
    check.status === "failed" && wanted.has(check.id) && !check.waived
      ? { ...check, waived: { at } }
      : check
  ));
  const verdict = computeVerdict(checks);
  return { ...report, checks, verdict, ok: verdict === "passed" };
}

// 同一类失败签名：用于识别“修复后还是同一个失败”，停止重复修应用
export function failureSignature(report: VerificationReport): string {
  return report.checks
    .filter((c) => c.status === "failed" && !c.waived)
    // 去掉实际看到的页面内容/控件摘要等易变诊断，只保留步骤与失败原因
    .map((c) => `${c.id}:${c.code ?? ""}:${(c.detail ?? "").split(/[（(]/)[0].trim().slice(0, 500)}`)
    .sort()
    .join("|");
}

export function reportFailureSummary(report: VerificationReport, maxLength = 1200) {
  const failed = report.checks.filter((c) => c.status === "failed");
  const lines = failed.map((c, i) => {
    const detail = c.detail ? `：${c.detail}` : "";
    const errors = c.errors?.length ? `；页面报错：${c.errors.slice(0, 2).join(" | ")}` : "";
    return `${i + 1}. ${c.title}${detail}${errors}`;
  });
  return (`自动验收未通过：\n${lines.join("\n")}`).slice(0, maxLength);
}

const locatorText = (locator?: Locator) => {
  if (!locator) return "页面";
  return locator.text || locator.label || locator.placeholder || locator.testId || locator.css || locator.role || "元素";
};

export function describeStep(step: VerifyStep): string {
  switch (step.act) {
    case "fill": return `在「${locatorText(step.target)}」输入「${step.value}」`;
    case "click": return `点击「${locatorText(step.target)}」`;
    case "press": return `按 ${step.key}`;
    case "select": return `在「${locatorText(step.target)}」选择「${step.value}」`;
    case "expectVisible": return `看到「${locatorText(step.target)}」`;
    case "expectHidden": return `「${locatorText(step.target)}」不再显示`;
    case "expectText": return `看到文字「${step.contains}」`;
    case "expectCount": {
      const want = step.equals !== undefined ? `等于 ${step.equals}` : step.min !== undefined ? `至少 ${step.min}` : `最多 ${step.max}`;
      return `「${locatorText(step.target)}」数量${want}`;
    }
    case "reload": return "刷新页面";
  }
}
