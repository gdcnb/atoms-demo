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

type StepDesc = { desc?: string; phase?: "setup" };

export type VerifyStep =
  | ({ act: "fill"; target: Locator; value: string } & StepDesc)
  | ({ act: "click"; target: Locator } & StepDesc)
  | ({ act: "press"; key: string; target?: Locator } & StepDesc)
  | ({ act: "select"; target: Locator; value: string } & StepDesc)
  | ({ act: "expectVisible"; target: Locator } & StepDesc)
  | ({ act: "expectHidden"; target: Locator } & StepDesc)
  | ({ act: "expectText"; target?: Locator; contains: string } & StepDesc)
  | ({ act: "expectCount"; target: Locator; equals?: number; min?: number; max?: number } & StepDesc)
  | ({ act: "expectValue"; target: Locator; contains: string } & StepDesc)
  | ({ act: "expectNonEmpty"; target: Locator } & StepDesc)
  | ({ act: "expectNoOverflow"; target: Locator } & StepDesc)
  | ({ act: "reload" } & StepDesc);

export type FlowSource = "core" | "existing" | "added" | "requested";

export type AcceptanceFlow = {
  id: string;
  title: string;
  criterion?: string;
  steps: VerifyStep[];
  // core=首次生成；existing=修改前已有的回归流程；added=本次修改新增的流程
  source?: FlowSource;
  // 条件流程可在手机视口（390×844）下执行，用于核对仅在窄屏出现的问题
  viewport?: "mobile";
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
  warnings?: string[];
};

export type FailureCode = "target" | "overlay" | "assertion" | "layout" | "app-error" | "timeout" | "verifier" | "unknown";

// 自动验证只作为人工回归的辅助：
// usability=页面不可用（唯一硬阻断）；app=疑似应用问题；flow=疑似验收流程/定位问题；
// flaky=偶发不稳定；risk=容错/稳定性风险；infra=自动验证未完成。
export type IssueKind = "usability" | "app" | "flow" | "flaky" | "risk" | "infra";

export type RecoveryInfo = {
  attempted: boolean;
  applied: boolean;
  attempts?: number;
  actions?: number;
  reason?: string;
};

export type CheckVisualHighlight = {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "target" | "overlay" | "similar" | "scope" | "page";
  label?: string;
  step?: number;
};

// 失败瞬间的静态页面快照 + 红框标注（文档坐标）；没有快照的旧报告回退到纯文字展示
export type CheckVisual = {
  html: string;
  width: number;
  height: number;
  scrollX?: number;
  scrollY?: number;
  highlights: CheckVisualHighlight[];
};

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
  // 失败现场快照（用于界面红框定位）；不参与结论和修复签名
  visual?: CheckVisual;
  // 流程内可核对子项的进度（用于反馈条件是否可量化改善）
  progress?: { passed: number; total: number };
  // 给模型参考的紧凑诊断（遮挡元素、关键计算样式等），不参与失败签名
  diagnostics?: string[];
  // 该失败在当前基础版本中已经存在，属于历史遗留而不是本次新增破坏
  historical?: boolean;
  // 用户手动验证后确认“没问题”而关闭的自动失败项/未执行项；保留原始失败原因
  waived?: { at: number; note?: string };
  // 该流程因为共享的前置步骤失败而没有执行（status=skipped）
  blockedBy?: string;
  // 多次重跑结果不一致：可能是偶发问题；仅作为人工回归参考，不单独判定应用缺陷
  flaky?: boolean;
  // 自动归因标签，帮助用户人工回归时判断先看哪里
  issueKind?: IssueKind;
  // 运行时观察-恢复记录：在失败现场尝试补齐中间操作，断言保持冻结
  recovery?: RecoveryInfo;
};

export type Verdict = "passed" | "partial" | "blocked";

export type ManualVerification = {
  state: "pending" | "confirmed";
  requestedAt: number;
  confirmedAt?: number;
};

export type VerificationReport = {
  ok: boolean;
  verdict: Verdict;
  durationMs: number;
  flowsCount: number;
  checks: VerificationCheck[];
  note?: string;
  // 定向验证只跑了重点流程，剩余检查尚未运行；仅作提示，不阻断保存
  incomplete?: boolean;
  // 验收中途被用户停止时保存的部分检查结果（候选仍可作为下一轮草稿）
  stopped?: boolean;
  // 自动验收异常时由用户切换人工验证：pending=人工验证中，confirmed=已确认正常（等价全部人工关闭）
  manual?: ManualVerification;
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

const cleanStepDesc = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const desc = value.replace(/\s+/g, " ").trim();
  if (!desc || desc.length > 60) return undefined;
  if (/#[A-Za-z0-9_-]+|\.[A-Za-z][\w-]*|\[[^\]]+\]|=>|`|\b(?:css|selector)\b/i.test(desc)) return undefined;
  return desc;
};

export function normalizeStep(value: unknown): VerifyStep | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  const act = source.act;
  const desc = cleanStepDesc(source.desc);
  const phase = source.phase === "setup" ? "setup" as const : undefined;
  const withDesc = <T extends VerifyStep>(step: T): T => ({
    ...step,
    ...(desc ? { desc } : {}),
    ...(phase ? { phase } : {}),
  }) as T;
  switch (act) {
    case "fill": {
      const target = normalizeLocator(source.target);
      if (!target || typeof source.value !== "string" || source.value.length > 500) return null;
      return withDesc({ act, target, value: source.value } as VerifyStep);
    }
    case "click": {
      const target = normalizeLocator(source.target);
      return target ? withDesc({ act, target } as VerifyStep) : null;
    }
    case "press": {
      const key = text(source.key, 20);
      const target = source.target == null ? undefined : normalizeLocator(source.target);
      if (!key || (source.target != null && !target)) return null;
      return target ? withDesc({ act, key, target } as VerifyStep) : withDesc({ act, key } as VerifyStep);
    }
    case "select": {
      const target = normalizeLocator(source.target);
      const val = text(source.value, 200);
      return target && val ? withDesc({ act, target, value: val } as VerifyStep) : null;
    }
    case "expectVisible":
    case "expectHidden": {
      const target = normalizeLocator(source.target);
      return target ? withDesc({ act, target } as VerifyStep) : null;
    }
    case "expectText": {
      const contains = text(source.contains, 200);
      const target = source.target == null ? undefined : normalizeLocator(source.target);
      if (!contains || (source.target != null && !target)) return null;
      return target ? withDesc({ act, target, contains } as VerifyStep) : withDesc({ act, contains } as VerifyStep);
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
      return any ? withDesc(next) : null;
    }
    case "expectValue": {
      const target = normalizeLocator(source.target);
      const contains = text(source.contains, 200);
      return target && contains ? withDesc({ act, target, contains } as VerifyStep) : null;
    }
    case "expectNonEmpty": {
      const target = normalizeLocator(source.target);
      return target ? withDesc({ act, target } as VerifyStep) : null;
    }
    case "expectNoOverflow": {
      const target = normalizeLocator(source.target);
      return target ? withDesc({ act, target } as VerifyStep) : null;
    }
    case "reload":
      return withDesc({ act: "reload" } as VerifyStep);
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
    const flowSource = source.source === "core" || source.source === "existing" || source.source === "added" || source.source === "requested" ? source.source : undefined;
    const viewport = source.viewport === "mobile" ? "mobile" as const : undefined;
    if (!Array.isArray(source.steps) || !source.steps.length) return { error: `流程 ${id} 没有操作步骤` };
    if (source.steps.length > MAX_STEPS) return { error: `流程 ${id} 步骤超过 ${MAX_STEPS} 步` };
    const steps: VerifyStep[] = [];
    for (const rawStep of source.steps) {
      const step = normalizeStep(rawStep);
      if (!step) return { error: `流程 ${id} 有无法识别的步骤` };
      steps.push(step);
    }
    flows.push({ id, title, ...(criterion ? { criterion } : {}), ...(flowSource ? { source: flowSource } : {}), ...(viewport ? { viewport } : {}), steps });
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
      case "expectValue":
        return [step.act, step.contains];
      case "expectNonEmpty":
        return [step.act];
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
      // 标题和标准沿用旧值，保证同一 id 的含义不变；旧流程缺少人类可读描述时可由新输出补全
      next.title = prev.title;
      next.criterion = prev.criterion;
      if (prev.viewport) next.viewport = prev.viewport;
      next.steps = next.steps.map((step, index) => {
        const desc = prev.steps[index]?.desc ?? step.desc;
        const phase = step.phase ?? prev.steps[index]?.phase;
        return { ...step, ...(desc ? { desc } : {}), ...(phase ? { phase } : {}) };
      });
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
    case "expectValue": return `expectValue:${step.contains}`;
    case "expectNonEmpty": return "expectNonEmpty";
    case "expectNoOverflow": return "expectNoOverflow";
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
      if (prev.viewport) next.viewport = prev.viewport;
      let j = 0;
      for (const step of next.steps) {
        if (j < prev.steps.length && coreStepKey(step) === coreStepKey(prev.steps[j])) {
          const desc = prev.steps[j].desc ?? step.desc;
          if (desc) step.desc = desc;
          const phase = step.phase ?? prev.steps[j].phase;
          if (phase) step.phase = phase;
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
      if (j !== prev.steps.length) {
        lastError = `流程 ${prev.id} 的原操作/断言必须按原顺序保留，不能删除或改写`;
        ok = false;
        break;
      }
    }
    if (ok) return { flows };
  }
  return { error: lastError };
}

// 编译期校验 CSS 定位器：id/class 必须在 HTML（含脚本模板与 CSS）里真实出现过，
// 避免模型编造 #rec 这类不存在的选择器，把应用正常误判成缺陷。
export function cssSelectorIssues(flows: AcceptanceFlow[], html: string): string[] {
  const ids = new Set<string>();
  const classes = new Set<string>();
  const addIds = (re: RegExp) => { let m: RegExpExecArray | null; while ((m = re.exec(html))) ids.add(m[1]); };
  const addClasses = (re: RegExp) => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      for (const token of m[1].split(/\s+/)) if (token) classes.add(token);
    }
  };
  addIds(/\bid\s*=\s*["']([^"']+)["']/gi);
  addIds(/getElementById\(\s*["']([^"']+)["']\s*\)/g);
  addIds(/\$\(\s*["']([A-Za-z][\w-]*)["']\s*\)/g);
  addIds(/querySelector(?:All)?\(\s*["']#([\w-]+)/g);
  addClasses(/\bclass\s*=\s*["']([^"']+)["']/gi);
  addClasses(/\bclassName\s*=\s*["']([^"']+)["']/gi);
  addClasses(/\bclassList\.(?:add|remove|toggle)\(\s*["']([^"']+)["']/g);
  addClasses(/\.([A-Za-z_][\w-]*)/g);

  const issues: string[] = [];
  for (const flow of flows) {
    for (const step of flow.steps) {
      if (!("target" in step) || !step.target) continue;
      const target = step.target;
      if (!target.css || target.text || target.label || target.placeholder || target.testId || target.role) continue;
      const selector = target.css.replace(/\[[^\]]*\]/g, "");
      const missing: string[] = [];
      let m: RegExpExecArray | null;
      const idRe = /#([A-Za-z0-9_-]+)/g;
      while ((m = idRe.exec(selector))) {
        if (!ids.has(m[1])) missing.push(`#${m[1]}`);
      }
      const clsRe = /\.([A-Za-z_][\w-]*)/g;
      while ((m = clsRe.exec(selector))) {
        if (!classes.has(m[1])) missing.push(`.${m[1]}`);
      }
      if (missing.length) {
        issues.push(`流程「${flow.title}」的定位器 ${target.css} 中 ${missing.join("、")} 在页面里不存在`);
      }
    }
  }
  return issues;
}

// 可用性硬检查：只有“页面能不能被打开/带已有数据打开”失败才算页面不可用。
// slow-storage / storage-error 属于容错风险，流程断言失败属于待人工回归问题，都不阻断保存。
export function isUsabilityCheck(check: Pick<VerificationCheck, "id" | "kind">): boolean {
  return check.kind !== "flow" && (check.id === "open" || check.id === "existing-data");
}

export function usabilityFailure(checks: VerificationCheck[]): VerificationCheck | undefined {
  return checks.find((c) => isUsabilityCheck(c) && c.status === "failed" && !c.waived);
}

// 流程静态 lint：只提示明显的脚本疑点，不阻断运行/保存；用于减少展示给用户的无效问题。
export function flowLintWarnings(flows: AcceptanceFlow[], html: string): string[] {
  const warnings: string[] = [];
  const source = html.toLowerCase();
  for (const flow of flows) {
    if (flow.steps.length > 12) {
      warnings.push(`流程「${flow.title}」步骤较长（${flow.steps.length} 步），单步定位问题容易牵连整条流程`);
    }
    const typed = flow.steps
      .flatMap((step) => step.act === "fill" || step.act === "select" ? [step.value] : [])
      .filter((value) => value.length >= 2)
      .map((value) => value.toLowerCase());
    for (const step of flow.steps) {
      let expected = "";
      if (step.act === "expectText" && step.contains) expected = step.contains;
      else if (step.act === "expectVisible" && step.target?.text) expected = step.target.text;
      if (!expected || expected.length < 2) continue;
      const needle = expected.toLowerCase();
      if (!source.includes(needle) && !typed.some((value) => value.includes(needle))) {
        warnings.push(`流程「${flow.title}」断言的文字「${expected.slice(0, 30)}」未出现在 HTML 或流程输入值中，可能是动态生成或文案不一致`);
      }
    }
  }
  return [...new Set(warnings)].slice(0, 4);
}

// 是否属于“需要展示给用户处理/人工确认”的问题项：
// 失败项（未人工关闭）都算；未执行项只算流程；可选的通用检查（例如无数据时“已有数据打开”跳过）不算问题。
export function isPendingCheck(check: VerificationCheck): boolean {
  if (check.waived) return false;
  if (check.status === "failed") return true;
  return check.status === "skipped" && check.kind === "flow";
}

// 新结论语义：自动验证只是辅助。
// - blocked：确认页面不可用（唯一阻断）；
// - partial：页面可用，但存在待人工回归确认的问题/未执行项/容错风险；
// - passed：自动检查全部通过或已人工关闭。
export function computeVerdict(checks: VerificationCheck[], manual?: ManualVerification): Verdict {
  // 人工验证中：明确由用户接管，即使自动硬检查失败也不标自动不可用，等待人工走查确认
  if (manual?.state === "pending") return "partial";
  if (usabilityFailure(checks)) return "blocked";
  return checks.some(isPendingCheck) ? "partial" : "passed";
}

export function issueKindForCheck(check: Pick<VerificationCheck, "id" | "kind" | "code" | "flaky">): IssueKind {
  if (isUsabilityCheck(check)) return "usability";
  if (check.kind === "infra") return "infra";
  if (check.flaky) return "flaky";
  if (check.id === "slow-storage" || check.id === "storage-error") return "risk";
  if (check.kind === "flow") {
    if (check.code === "timeout") return "flaky";
    if (check.code === "verifier" || check.code === "overlay") return "flow";
    return "app";
  }
  return "app";
}

// 修改/修复时，原有回归流程失败不允许替换当前版本；本次新增流程失败可先交付为“有未通过项”
export function hasRegressionFailure(report: VerificationReport, flows: AcceptanceFlow[]): boolean {
  const existing = new Set(flows.filter((f) => f.source === "existing").map((f) => f.id));
  if (!existing.size) return false;
  return report.checks.some((c) => c.kind === "flow" && c.status === "failed" && !c.waived && c.flowId && existing.has(c.flowId));
}

export function isAssertionStep(step: VerifyStep): boolean {
  return step.act === "expectVisible" || step.act === "expectHidden" || step.act === "expectText" || step.act === "expectCount" || step.act === "expectValue" || step.act === "expectNonEmpty" || step.act === "expectNoOverflow";
}

// 前置准备步骤（phase=setup）必须连续出现在流程开头；这些步骤失败时后续依赖流程不再执行
export function setupStepCount(flow: AcceptanceFlow): number {
  let count = 0;
  while (count < flow.steps.length && flow.steps[count].phase === "setup") count++;
  return count;
}

// 前置准备到某一步为止的“能力签名”：忽略具体输入值/期望文案，用于识别不同流程共用的前置步骤
export function setupStageKey(flow: AcceptanceFlow, endIndex: number): string {
  const parts = flow.steps.slice(0, Math.max(0, endIndex) + 1).map((step) => {
    switch (step.act) {
      case "fill": return ["fill", step.target];
      case "select": return ["select", step.target];
      case "click": return ["click", step.target];
      case "press": return ["press", step.key, step.target ?? null];
      case "expectVisible": return ["expectVisible", step.target];
      case "expectHidden": return ["expectHidden", step.target];
      case "expectText": return ["expectText", step.target ?? null];
      case "expectCount": return ["expectCount", step.target];
      case "expectValue": return ["expectValue", step.target];
      case "expectNonEmpty": return ["expectNonEmpty", step.target];
      case "expectNoOverflow": return ["expectNoOverflow", step.target];
      case "reload": return ["reload"];
    }
  });
  return JSON.stringify(parts);
}

// 自动验收对人工验证的提示：只有页面可用性检查失败才提示不可用。
// 仅用于界面提示与二次确认；人工验证是兜底通道，不以此隐藏按钮或拒绝保存。
export function manualVerifyBlockReason(input: {
  kind: string;
  flows: AcceptanceFlow[];
  checks: VerificationCheck[];
  baseReport?: VerificationReport | null;
}): string | null {
  const { checks } = input;
  const open = checks.find((c) => c.id === "open");
  if (!open || open.status === "running") return "页面尚未确认可打开";
  if (open.status === "failed" && !open.waived) return "页面无法正常打开";
  if (open.status !== "passed" && !(open.status === "failed" && open.waived)) return "页面尚未确认可打开";
  const usability = usabilityFailure(checks);
  if (usability) return `页面当前不可用：${usability.title}`;
  const usabilityRunning = checks.some((c) => isUsabilityCheck(c) && c.status === "running");
  if (usabilityRunning) return "基础可用性检查尚未完成";
  return null;
}

// 反馈条件的可量化进度：命中条件流程里的断言子项；已人工关闭的失败项视为已确认
export function conditionProgress(flows: AcceptanceFlow[], report: VerificationReport): { passed: number; total: number; complete: boolean } {
  const byFlow = new Map<string, VerificationCheck>();
  for (const check of report.checks) {
    if (check.flowId) byFlow.set(check.flowId, check);
    if (check.id.startsWith("flow-")) byFlow.set(check.id.slice(5), check);
  }
  let passed = 0;
  let total = 0;
  for (const flow of flows) {
    const expected = Math.max(1, flow.steps.filter(isAssertionStep).length);
    total += expected;
    const check = byFlow.get(flow.id);
    if (!check) continue;
    if (check.status === "passed" || (check.status === "failed" && check.waived)) {
      passed += expected;
    } else if (check.status === "failed" && check.progress) {
      passed += Math.min(expected, Math.max(0, check.progress.passed));
    }
  }
  return { passed, total, complete: total > 0 && passed >= total };
}

function failedIdentity(report: VerificationReport | null | undefined) {
  const ids = new Set<string>();
  const flows = new Set<string>();
  for (const check of report?.checks ?? []) {
    if (check.status !== "failed") continue;
    ids.add(check.id);
    if (check.flowId) flows.add(check.flowId);
  }
  return { ids, flows };
}

// 本次修改是否引入了基础版本里原本没有的破坏：硬检查新失败，或原本通过/不存在的已有流程如今失败。
// 基础版本里就已失败的无关流程（历史遗留）不算新破坏；requested 是本次反馈的目标条件，单独按进度判断。
export function hasNewBreakage(report: VerificationReport, flows: AcceptanceFlow[], baseReport?: VerificationReport | null): boolean {
  const base = failedIdentity(baseReport);
  const byId = new Map(flows.map((flow) => [flow.id, flow]));
  for (const check of report.checks) {
    if (check.status !== "failed" || check.waived) continue;
    if (check.kind === "generic" || check.kind === "infra") {
      if (!base.ids.has(check.id)) return true;
      continue;
    }
    if (check.kind !== "flow") continue;
    const flowId = check.flowId ?? (check.id.startsWith("flow-") ? check.id.slice(5) : "");
    const flow = byId.get(flowId);
    if (flow?.source === "requested") continue;
    if (flow && flow.source === "added") continue;
    if (base.flows.has(flowId) || base.ids.has(check.id)) continue;
    return true;
  }
  return false;
}

// 把基础版本已失败的检查标记为历史遗留，供界面区分“本次新坏”与“旧账”
export function markHistoricalFailures(report: VerificationReport, baseReport?: VerificationReport | null): VerificationReport {
  if (!baseReport) return report;
  const base = failedIdentity(baseReport);
  const checks = report.checks.map((check) => {
    if (check.status !== "failed" || check.waived) return check;
    const old = base.ids.has(check.id) || Boolean(check.flowId && base.flows.has(check.flowId));
    return old ? { ...check, historical: true } : check;
  });
  return { ...report, checks };
}

const VISUAL_HTML_MAX = 80_000;
const VISUAL_HIGHLIGHT_KINDS = new Set<CheckVisualHighlight["kind"]>(["target", "overlay", "similar", "scope", "page"]);

// 快照只作为静态页面展示：去掉脚本、嵌入对象、事件处理属性、javascript: 链接和 meta refresh
export function stripSnapshotHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<script\b[^>]*>/gi, "")
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "")
    .replace(/<iframe\b[^>]*\/>/gi, "")
    .replace(/<object\b[^>]*>[\s\S]*?<\/object\s*>/gi, "")
    .replace(/<embed\b[^>]*\/?>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, "")
    .replace(/<link\b[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:href|src|action|xlink:href)\s*=\s*(["'])\s*javascript:[\s\S]*?\1/gi, ' href="#"')
    .replace(/\s(?:href|src|action|xlink:href)\s*=\s*javascript:[^\s>]+/gi, ' href="#"')
    .replace(/\ssrcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}

const clampNumber = (value: unknown, min: number, max: number): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, value));
};

export function sanitizeCheckVisual(value: unknown): CheckVisual | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  if (typeof source.html !== "string" || source.html.trim().length < 20) return undefined;
  const html = stripSnapshotHtml(source.html);
  if (html.length > VISUAL_HTML_MAX) return undefined;
  const width = clampNumber(source.width, 320, 3840);
  const height = clampNumber(source.height, 200, 3840);
  if (width === null || height === null) return undefined;
  if (!Array.isArray(source.highlights)) return undefined;
  const highlights: CheckVisualHighlight[] = [];
  for (const raw of source.highlights.slice(0, 8)) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const within = (raw: unknown, min: number, max: number): number | null => {
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max) return null;
      return raw;
    };
    const x = within(item.x, 0, 200_000);
    const y = within(item.y, 0, 200_000);
    const w = within(item.width, 1, 20_000);
    const h = within(item.height, 1, 20_000);
    if (x === null || y === null || w === null || h === null) continue;
    const kind = typeof item.kind === "string" && VISUAL_HIGHLIGHT_KINDS.has(item.kind as CheckVisualHighlight["kind"])
      ? item.kind as CheckVisualHighlight["kind"]
      : "target";
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim().slice(0, 80) : undefined;
    const step = typeof item.step === "number" && Number.isInteger(item.step) && item.step >= 1 && item.step <= 100 ? item.step : undefined;
    highlights.push({
      x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h), kind,
      ...(label ? { label } : {}),
      ...(step ? { step } : {}),
    });
  }
  if (!highlights.length) return undefined;
  const scrollX = clampNumber(source.scrollX, 0, 200_000);
  const scrollY = clampNumber(source.scrollY, 0, 200_000);
  return {
    html,
    width: Math.round(width),
    height: Math.round(height),
    ...(scrollX ? { scrollX: Math.round(scrollX) } : {}),
    ...(scrollY ? { scrollY: Math.round(scrollY) } : {}),
    highlights,
  };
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
    const detail = item.detail === undefined ? undefined : typeof item.detail === "string" ? item.detail.slice(0, 1200) : undefined;
    const errors = Array.isArray(item.errors)
      ? item.errors.filter((e): e is string => typeof e === "string").slice(0, 5).map((e) => e.slice(0, 300))
      : undefined;
    const code = item.code === "target" || item.code === "overlay" || item.code === "assertion" || item.code === "layout" || item.code === "app-error" || item.code === "timeout" || item.code === "verifier"
      ? item.code
      : undefined;
    const diagnostics = Array.isArray(item.diagnostics)
      ? item.diagnostics.filter((d): d is string => typeof d === "string" && Boolean(d.trim())).slice(0, 6).map((d) => d.slice(0, 240))
      : undefined;
    const rawProgress = item.progress && typeof item.progress === "object" ? (item.progress as Record<string, unknown>) : null;
    const progress = rawProgress
      && typeof rawProgress.passed === "number" && Number.isFinite(rawProgress.passed)
      && typeof rawProgress.total === "number" && Number.isFinite(rawProgress.total)
      && rawProgress.total >= 1 && rawProgress.total <= 100
      ? { passed: Math.max(0, Math.min(rawProgress.total, Math.round(rawProgress.passed))), total: Math.round(rawProgress.total) }
      : undefined;
    const rawWaived = item.waived && typeof item.waived === "object" ? (item.waived as Record<string, unknown>) : null;
    const waived = rawWaived && typeof rawWaived.at === "number" && Number.isFinite(rawWaived.at)
      ? { at: Math.round(rawWaived.at), ...(typeof rawWaived.note === "string" && rawWaived.note.trim() ? { note: rawWaived.note.slice(0, 200) } : {}) }
      : undefined;
    const visual = item.visual === undefined ? undefined : sanitizeCheckVisual(item.visual);
    const blockedBy = typeof item.blockedBy === "string" && item.blockedBy.trim() ? item.blockedBy.trim().slice(0, 80) : undefined;
    const flaky = item.flaky === true ? true : undefined;
    const rawRecovery = item.recovery && typeof item.recovery === "object" ? (item.recovery as Record<string, unknown>) : null;
    const recovery: RecoveryInfo | undefined = rawRecovery && typeof rawRecovery.attempted === "boolean"
      ? {
        attempted: rawRecovery.attempted,
        applied: rawRecovery.applied === true,
        ...(typeof rawRecovery.attempts === "number" && Number.isInteger(rawRecovery.attempts) && rawRecovery.attempts >= 0 && rawRecovery.attempts <= 10
          ? { attempts: rawRecovery.attempts }
          : {}),
        ...(typeof rawRecovery.actions === "number" && Number.isInteger(rawRecovery.actions) && rawRecovery.actions >= 0 && rawRecovery.actions <= 20
          ? { actions: rawRecovery.actions }
          : {}),
        ...(typeof rawRecovery.reason === "string" && rawRecovery.reason.trim() ? { reason: rawRecovery.reason.trim().slice(0, 160) } : {}),
      }
      : undefined;
    const baseCheck: VerificationCheck = {
      id, title, kind, status,
      ...(criterion ? { criterion } : {}),
      ...(flowId ? { flowId } : {}),
      ...(detail ? { detail } : {}),
      ...(errors?.length ? { errors } : {}),
      ...(code ? { code } : {}),
      ...(diagnostics?.length ? { diagnostics } : {}),
      ...(progress ? { progress } : {}),
      ...(item.historical === true ? { historical: true } : {}),
      ...(visual ? { visual } : {}),
      ...(waived ? { waived } : {}),
      ...(blockedBy ? { blockedBy } : {}),
      ...(flaky ? { flaky } : {}),
      ...(recovery ? { recovery } : {}),
    };
    const issueKind = item.issueKind === "usability" || item.issueKind === "app" || item.issueKind === "flow" || item.issueKind === "flaky" || item.issueKind === "risk" || item.issueKind === "infra"
      ? item.issueKind
      : (status === "failed" && !waived ? issueKindForCheck(baseCheck) : undefined);
    checks.push({ ...baseCheck, ...(issueKind ? { issueKind } : {}) });
  }
  const rawManual = source.manual && typeof source.manual === "object" ? (source.manual as Record<string, unknown>) : null;
  const manual: ManualVerification | undefined = rawManual
    && (rawManual.state === "pending" || rawManual.state === "confirmed")
    && typeof rawManual.requestedAt === "number" && Number.isFinite(rawManual.requestedAt)
    ? {
      state: rawManual.state,
      requestedAt: Math.round(rawManual.requestedAt),
      ...(rawManual.state === "confirmed" && typeof rawManual.confirmedAt === "number" && Number.isFinite(rawManual.confirmedAt)
        ? { confirmedAt: Math.round(rawManual.confirmedAt) }
        : {}),
    }
    : undefined;
  const incomplete = source.incomplete === true;
  const stopped = source.stopped === true;
  const verdict = computeVerdict(checks, manual);
  return {
    ok: verdict === "passed",
    verdict,
    durationMs: typeof source.durationMs === "number" && Number.isFinite(source.durationMs) ? Math.max(0, Math.round(source.durationMs)) : 0,
    flowsCount: typeof source.flowsCount === "number" && Number.isInteger(source.flowsCount) ? Math.min(MAX_FLOWS, Math.max(0, source.flowsCount)) : 0,
    checks,
    ...(incomplete ? { incomplete: true } : {}),
    ...(stopped ? { stopped: true } : {}),
    ...(manual ? { manual } : {}),
    ...(typeof source.note === "string" && source.note.trim() ? { note: source.note.slice(0, 300) } : {}),
  };
}

// 发给客户端的轻量基线报告：只保留判定是否新增破坏需要的状态，不带快照/详情
export function slimReportForClient(report: VerificationReport | null | undefined): VerificationReport | null {
  if (!report) return null;
  return {
    ok: report.ok,
    verdict: report.verdict,
    durationMs: 0,
    flowsCount: report.flowsCount,
    checks: report.checks.map((check) => ({
      id: check.id,
      title: check.title,
      kind: check.kind,
      status: check.status,
      ...(check.criterion ? { criterion: check.criterion } : {}),
      ...(check.flowId ? { flowId: check.flowId } : {}),
      ...(check.waived ? { waived: check.waived } : {}),
      ...(check.historical ? { historical: true } : {}),
      ...(check.blockedBy ? { blockedBy: check.blockedBy } : {}),
    })),
    ...(report.incomplete ? { incomplete: true } : {}),
    ...(report.manual ? { manual: report.manual } : {}),
  };
}

// 人工关闭某些失败/未执行项：保留原始记录，只在服务端写入 waived 并重算结论
export function applyWaivers(report: VerificationReport, checkIds: string[], at = Date.now()): VerificationReport {
  const wanted = new Set(checkIds.filter((id) => typeof id === "string" && id));
  if (!wanted.size) return report;
  const checks = report.checks.map((check) => (
    (check.status === "failed" || check.status === "skipped") && wanted.has(check.id) && !check.waived
      ? { ...check, waived: { at, note: "人工回归确认正常" } }
      : check
  ));
  const verdict = computeVerdict(checks, report.manual);
  return { ...report, checks, verdict, ok: verdict === "passed" };
}

// 人工验证保存时的报告：保留已跑出的部分检查，其余流程标为未执行，整体状态为“人工验证中”
export function buildManualPendingReport(checks: VerificationCheck[], flows: AcceptanceFlow[], requestedAt = Date.now()): VerificationReport {
  const next = checks.map((check) => (
    check.status === "running"
      ? { ...check, status: "skipped" as const, detail: check.detail || "人工验证：已停止自动验收" }
      : { ...check }
  ));
  const ids = new Set(next.map((check) => check.id));
  const flowIds = new Set(next.map((check) => check.flowId).filter((id): id is string => Boolean(id)));
  for (const flow of flows) {
    if (flowIds.has(flow.id) || ids.has(`flow-${flow.id}`)) continue;
    next.push({
      id: `flow-${flow.id}`,
      title: flow.title,
      kind: "flow",
      ...(flow.criterion ? { criterion: flow.criterion } : {}),
      flowId: flow.id,
      status: "skipped",
      detail: "人工验证：自动验收未执行",
    });
  }
  const manual: ManualVerification = { state: "pending", requestedAt };
  const verdict = computeVerdict(next, manual);
  return {
    ok: false,
    verdict,
    durationMs: 0,
    flowsCount: flows.length,
    checks: next,
    note: "人工验证中：自动验收尚未完成，请手动走查后确认正常",
    manual,
  };
}

// 人工走查确认正常：所有未通过/未执行项等价于全部人工关闭，保留原始记录
export function applyManualConfirmation(report: VerificationReport, at = Date.now()): VerificationReport {
  const manual: ManualVerification = {
    state: "confirmed",
    requestedAt: report.manual?.requestedAt ?? at,
    confirmedAt: at,
  };
  const checks = report.checks.map((check) => {
    if ((check.status === "failed" || (check.status === "skipped" && check.kind === "flow")) && !check.waived) {
      return { ...check, waived: { at, note: "人工验证确认正常" } };
    }
    return check;
  });
  const verdict = computeVerdict(checks, manual);
  return { ...report, checks, manual, verdict, ok: verdict === "passed", note: verdict === "passed" ? "人工验证确认正常，全部未通过/未执行项已按人工关闭处理" : report.note };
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
    const diagnostics = c.diagnostics?.length ? `；诊断：${c.diagnostics.slice(0, 3).join("；")}` : "";
    return `${i + 1}. ${c.title}${detail}${errors}${diagnostics}`;
  });
  return (`自动验收未通过：\n${lines.join("\n")}`).slice(0, maxLength);
}

const ROLE_LABELS: Record<string, string> = {
  button: "按钮", link: "链接", textbox: "输入框", checkbox: "复选框", combobox: "下拉框",
  option: "选项", heading: "标题", listitem: "列表项", tab: "标签页", radio: "单选框", switch: "开关",
};

// 给用户看的对象名只使用可读文案；CSS 选择器/testId 留在内部定位，不直接展示给用户
const locatorText = (locator?: Locator) => {
  if (!locator) return "";
  if (locator.text) return locator.text;
  if (locator.label) return locator.label;
  if (locator.placeholder) return `输入框「${locator.placeholder}」`;
  if (locator.role) return ROLE_LABELS[locator.role] || "页面元素";
  return "";
};

export function describeStep(step: VerifyStep): string {
  if (step.desc) return step.desc;
  switch (step.act) {
    case "fill": {
      const target = locatorText(step.target);
      return target ? `在「${target}」输入「${step.value}」` : `输入「${step.value}」`;
    }
    case "click": {
      const target = locatorText(step.target);
      return target ? `点击「${target}」` : "点击页面上的元素";
    }
    case "press": return `按 ${step.key}`;
    case "select": {
      const target = locatorText(step.target);
      return target ? `在「${target}」选择「${step.value}」` : `选择「${step.value}」`;
    }
    case "expectVisible": {
      const target = locatorText(step.target);
      return target ? `看到「${target}」` : "看到预期的页面内容";
    }
    case "expectHidden": {
      const target = locatorText(step.target);
      return target ? `「${target}」不再显示` : "预期内容不再显示";
    }
    case "expectText": return `看到文字「${step.contains}」`;
    case "expectCount": {
      const want = step.equals !== undefined ? `等于 ${step.equals}` : step.min !== undefined ? `至少 ${step.min}` : `最多 ${step.max}`;
      const target = locatorText(step.target);
      return target ? `「${target}」数量${want}` : `页面内容数量${want}`;
    }
    case "expectValue": {
      const target = locatorText(step.target);
      return target ? `「${target}」已填入「${step.contains}」` : `输入框已填入「${step.contains}」`;
    }
    case "expectNonEmpty": {
      const target = locatorText(step.target);
      return target ? `看到「${target}」里有实际文字内容` : "看到页面区域里有实际文字内容";
    }
    case "expectNoOverflow": {
      const target = locatorText(step.target);
      return target ? `「${target}」里的文字不超出边框` : "元素内容不超出边框";
    }
    case "reload": return "刷新页面";
  }
}

const SNAPSHOT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; form-action 'none'; base-uri 'none'";

const HIGHLIGHT_BASE = [
  "position:absolute",
  "box-sizing:border-box",
  "pointer-events:none",
  "border-radius:6px",
  "z-index:2147483646",
  "border:3px solid #dc2626",
  "background:rgba(239,68,68,.07)",
  "box-shadow:0 0 0 3px rgba(220,38,38,.16)",
].join(";");

const BADGE_STYLE = [
  "position:absolute",
  "width:22px",
  "height:22px",
  "border-radius:999px",
  "background:#dc2626",
  "color:#fff",
  "border:2px solid #fff",
  "box-shadow:0 1px 4px rgba(15,23,42,.3)",
  "font:700 13px/18px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
  "text-align:center",
  "pointer-events:none",
].join(";");

// 把保存的失败现场快照包装成可安全静态展示的文档：
// 禁止所有脚本/网络，叠加红框和编号，并按首个问题区域做纯 CSS 视口聚焦。
export function buildSnapshotDocument(visual: CheckVisual): string {
  const clean = sanitizeCheckVisual(visual);
  if (!clean) return "";
  const nonPage = clean.highlights.find((h) => h.kind !== "page");
  const focusX = nonPage ? Math.max(0, nonPage.x - 24) : clean.scrollX ?? 0;
  const focusY = nonPage ? Math.max(0, nonPage.y - 72) : clean.scrollY ?? 0;

  const boxes = clean.highlights.map((h, index) => {
    if (h.kind === "page") return "";
    const badgeTop = h.y < 26 ? 4 : -11;
    const badgeLeft = h.x < 16 ? 4 : -11;
    const overlayStyle = h.kind === "overlay" ? "border-style:dashed;background:rgba(245,158,11,.08);border-color:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.16);" : "";
    return `<div data-atoms-highlight="${index + 1}" data-highlight-kind="${h.kind}" style="${HIGHLIGHT_BASE};left:${h.x}px;top:${h.y}px;width:${h.width}px;height:${h.height}px;${overlayStyle}">`
      + `<span style="${BADGE_STYLE};left:${badgeLeft}px;top:${badgeTop}px;">${index + 1}</span></div>`;
  }).join("");

  // 不用脚本滚动页面：快照静态渲染时直接平移根元素，把首个问题区域带入视口。
  const style = `<style data-atoms-snapshot-style>`
    + `html{overflow-x:hidden!important;transform:translate(${-focusX}px,${-focusY}px)!important;transform-origin:top left!important;}`
    + `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;}`
    + `[data-atoms-snapshot-overlay]{position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;z-index:2147483646!important;pointer-events:none!important;}`
    + `</style>`;
  const headInject = `<meta http-equiv="Content-Security-Policy" content="${SNAPSHOT_CSP}">${style}`;
  const overlay = boxes ? `<div data-atoms-snapshot-overlay>${boxes}</div>` : "";

  let html = clean.html;
  if (/<\/head\s*>/i.test(html)) html = html.replace(/<\/head\s*>/i, (head) => headInject + head);
  else html = headInject + html;
  if (/<\/body\s*>/i.test(html)) html = html.replace(/<\/body\s*>/i, (body) => overlay + body);
  else html += overlay;
  return html;
}
