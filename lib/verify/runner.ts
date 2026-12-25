import { computeVerdict, describeStep, isAssertionStep, issueKindForCheck, sanitizeCheckVisual, setupStageKey, setupStepCount, type AcceptanceFlow, type CheckVisual, type RecoveryInfo, type VerificationCheck, type VerificationReport, type VerifyStep } from "./spec";
import { withVerifyRuntime } from "./probe";

type CheckStatus = VerificationCheck["status"];
type Progress = {
  id: string; title: string; kind: VerificationCheck["kind"]; status: CheckStatus; detail?: string;
  flowId?: string; code?: VerificationCheck["code"]; progress?: { passed: number; total: number }; blockedBy?: string;
  flaky?: boolean; issueKind?: VerificationCheck["issueKind"]; recovery?: RecoveryInfo;
};

export type RecoverFlowInput = {
  flow: AcceptanceFlow;
  failure: {
    code?: string;
    detail?: string;
    failedStepIndex: number;
    stepDesc?: string;
    pageState?: unknown;
  };
  round: number;
};

export type RecoverySuggestion = { actions: VerifyStep[]; reason?: string } | null;

export type VerifyOptions = {
  html: string;
  flows: AcceptanceFlow[];
  // 当前项目已保存的数据，用于验证“带数据打开不崩”；不会写回
  projectData?: Record<string, unknown> | null;
  // 修复轮定向验证：先只跑这些上轮失败的流程；失败立即返回不完整报告，通过后再补跑剩余检查
  focusFlowIds?: string[];
  // 只验证反馈条件流程（修改前确认当前版本是否确实不满足），不跑其余通用检查/旧流程
  conditionOnly?: boolean;
  // 验收小窗里的“终止”按钮：人工看到问题时立即中止本次自动验收
  onStop?: () => void;
  // 验收小窗里的“人工验证”按钮：随时可接管当前候选并交由人工走查保存；携带点击时的检查快照
  onManualVerify?: (checks: VerificationCheck[]) => void;
  // 流程失败后的运行时观察-恢复：只允许补充中间操作，断言保持冻结
  onRecoverFlow?: (input: RecoverFlowInput) => Promise<RecoverySuggestion>;
  onProgress?: (event: Progress) => void;
  signal?: AbortSignal;
};

type StorageBehavior = { delayMs: number; failGet: boolean; failSet: boolean };

type CommandResult = {
  ok: boolean;
  stepIndex?: number;
  message?: string;
  label?: string;
  actual?: string;
  errors?: string[];
  code?: string;
  failures?: { stepIndex: number; message: string; code?: string; actual?: string; label?: string; diagnostics?: string[] }[];
  diagnostics?: string[];
  assertionsTotal?: number;
  assertionsPassed?: number;
  visual?: unknown;
  result?: unknown;
};

type SnapshotResult = {
  title: string;
  visible: boolean;
  textLength: number;
  textSample: string;
  controls: string[];
  errors: string[];
  modals: string[];
  loading?: string;
};

class TimeoutError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = <T,>(value: T): T => {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
};

let stageStyleReady = false;
function ensureStageStyle() {
  if (stageStyleReady || document.getElementById("atoms-verify-style")) return;
  const style = document.createElement("style");
  style.id = "atoms-verify-style";
  style.textContent = "@keyframes atoms-verify-spin{to{transform:rotate(360deg)}}";
  document.head.appendChild(style);
  stageStyleReady = true;
}

// 让验收过程可见：右下角的小窗口里直接显示正在被操作的候选页面。
// 必须留在视口内（WebKit 会节流离屏 iframe 的定时器），同时不拦截用户点击。
class VerifyStage {
  readonly screen: HTMLDivElement;
  private root: HTMLDivElement;
  private label: HTMLSpanElement;
  private slot: HTMLDivElement;
  private logicalWidth = 1280;
  private logicalHeight = 800;
  private manualBtn: HTMLButtonElement | null = null;
  private readonly onResize = () => this.resize();

  constructor(onStop?: () => void, onManualVerify?: () => void) {
    ensureStageStyle();
    this.root = document.createElement("div");
    this.root.dataset.verifyStage = "1";
    this.root.setAttribute("aria-hidden", "true");
    Object.assign(this.root.style, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      width: "min(460px, calc(100vw - 24px))",
      zIndex: "30",
      overflow: "hidden",
      pointerEvents: "none",
      background: "#fff",
      borderRadius: "14px",
      border: "1px solid #e2e8f0",
      boxShadow: "0 12px 32px rgba(15,23,42,0.18)",
      fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
      color: "#0f172a",
    });
    const header = document.createElement("div");
    Object.assign(header.style, {
      display: "flex", alignItems: "center", gap: "8px", height: "34px", padding: "0 12px",
      background: "#f8fafc", borderBottom: "1px solid #e2e8f0", fontSize: "12px", fontWeight: "600",
    });
    const spinner = document.createElement("span");
    Object.assign(spinner.style, {
      width: "12px", height: "12px", borderRadius: "50%", flexShrink: "0",
      border: "2px solid #ccfbf1", borderTopColor: "#0f766e",
      animation: "atoms-verify-spin 0.9s linear infinite",
    });
    this.label = document.createElement("span");
    this.label.textContent = "正在准备自动验收…";
    Object.assign(this.label.style, { minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" });
    const badge = document.createElement("span");
    badge.textContent = "通过后才保存版本";
    Object.assign(badge.style, { marginLeft: "auto", flexShrink: "0", fontSize: "11px", fontWeight: "500", color: "#64748b" });
    header.append(spinner, this.label, badge);
    if (onStop) {
      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.dataset.stopVerification = "1";
      stopBtn.textContent = "终止验收";
      stopBtn.setAttribute("aria-label", "终止自动验收");
      stopBtn.title = "发现页面有问题？立即终止自动验收，当前版本保持不变";
      Object.assign(stopBtn.style, {
        flexShrink: "0", marginLeft: "4px", padding: "3px 8px", borderRadius: "6px",
        border: "1px solid #fecaca", background: "#fff5f5", color: "#b91c1c",
        fontSize: "11px", fontWeight: "600", cursor: "pointer", pointerEvents: "auto",
      });
      stopBtn.addEventListener("click", () => {
        stopBtn.disabled = true;
        stopBtn.textContent = "终止中…";
        onStop();
      });
      header.append(stopBtn);
    }
    if (onManualVerify) {
      const manualBtn = document.createElement("button");
      manualBtn.type = "button";
      manualBtn.dataset.manualVerify = "1";
      manualBtn.textContent = "人工验证";
      manualBtn.setAttribute("aria-label", "切换到人工验证");
      manualBtn.title = "停止自动验收并保存为人工验证版本，由你手动走查";
      Object.assign(manualBtn.style, {
        display: "none", flexShrink: "0", marginLeft: "4px", padding: "3px 8px", borderRadius: "6px",
        border: "1px solid #bfdbfe", background: "#eff6ff", color: "#1d4ed8",
        fontSize: "11px", fontWeight: "600", cursor: "pointer", pointerEvents: "auto",
      });
      manualBtn.addEventListener("click", () => {
        manualBtn.disabled = true;
        manualBtn.textContent = "切换中…";
        onManualVerify();
      });
      this.manualBtn = manualBtn;
      header.append(manualBtn);
    }

    this.slot = document.createElement("div");
    Object.assign(this.slot.style, { width: "100%", aspectRatio: "16 / 10", overflow: "hidden", background: "#fff", position: "relative" });
    this.screen = document.createElement("div");
    Object.assign(this.screen.style, { width: "1280px", height: "800px", transformOrigin: "top left", position: "absolute", left: "0", top: "0" });
    this.slot.appendChild(this.screen);
    this.root.append(header, this.slot);
    document.body.appendChild(this.root);
    this.resize();
    requestAnimationFrame(this.onResize);
    window.addEventListener("resize", this.onResize);
  }

  setLabel(text: string) {
    this.label.textContent = text;
  }

  setManualVerifyVisible(visible: boolean) {
    if (!this.manualBtn) return;
    this.manualBtn.style.display = visible ? "inline-block" : "none";
  }

  setViewport(width: number, height: number) {
    this.logicalWidth = width;
    this.logicalHeight = height;
    this.screen.style.width = `${width}px`;
    this.screen.style.height = `${height}px`;
    this.resize();
  }

  private resize() {
    const width = this.slot.clientWidth;
    const height = this.slot.clientHeight || width * 0.625;
    if (width > 0) {
      const scale = Math.min(width / this.logicalWidth, height / this.logicalHeight);
      this.screen.style.transform = `scale(${scale})`;
      this.screen.style.left = `${Math.max(0, (width - this.logicalWidth * scale) / 2)}px`;
      this.screen.style.top = `${Math.max(0, (height - this.logicalHeight * scale) / 2)}px`;
    }
  }

  destroy() {
    window.removeEventListener("resize", this.onResize);
    this.root.remove();
  }
}

// 一次 iframe 会话：测试存储 + 探针指令通道；只使用 postMessage，不依赖 allow-same-origin
class FrameSession {
  private iframe: HTMLIFrameElement;
  private store: Record<string, unknown>;
  private behavior: StorageBehavior;
  private seq = 0;
  private pending = new Map<string, { resolve: (v: CommandResult) => void; reject: (e: Error) => void; timer: number }>();
  private destroyed = false;
  private readonly onMessage = (event: MessageEvent) => this.handleMessage(event);

  constructor(
    html: string,
    store: Record<string, unknown>,
    behavior: StorageBehavior,
    mountTarget: HTMLElement,
    viewport: { width: number; height: number } = { width: 1280, height: 800 },
  ) {
    this.store = store;
    this.behavior = behavior;
    this.iframe = document.createElement("iframe");
    this.iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-modals");
    this.iframe.setAttribute("aria-hidden", "true");
    this.iframe.tabIndex = -1;
    this.iframe.title = "自动验收";
    // 挂到可见的验收小窗里（按比例缩放）；默认桌面 1280×800，条件流程可指定手机 390×844
    Object.assign(this.iframe.style, {
      width: `${viewport.width}px`,
      height: `${viewport.height}px`,
      border: "0",
      display: "block",
      background: "#fff",
    });
    window.addEventListener("message", this.onMessage);
    const loaded = new Promise<void>((resolve, reject) => {
      this.rejectLoaded = reject;
      const timer = window.setTimeout(() => reject(new TimeoutError("页面加载超时")), 5000);
      this.iframe.addEventListener("load", () => {
        window.clearTimeout(timer);
        resolve();
      }, { once: true });
    });
    this.iframe.srcdoc = withVerifyRuntime(html);
    mountTarget.appendChild(this.iframe);
    this.loaded = loaded;
  }

  private loaded: Promise<void>;
  private rejectLoaded?: (error: Error) => void;

  private reply(id: unknown, payload: object) {
    this.iframe.contentWindow?.postMessage({ type: "app-storage-result", id, ...payload }, "*");
  }

  private handleMessage(event: MessageEvent) {
    if (this.destroyed || event.source !== this.iframe.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "app-storage-get") {
      const respond = () => {
        if (this.behavior.failGet) return this.reply(msg.id, { ok: false, error: "存储读取失败" });
        const value = Object.prototype.hasOwnProperty.call(this.store, msg.key) ? this.store[msg.key] : null;
        this.reply(msg.id, { ok: true, value });
      };
      if (this.behavior.delayMs) window.setTimeout(respond, this.behavior.delayMs);
      else respond();
      return;
    }
    if (msg.type === "app-storage-set") {
      const respond = () => {
        if (this.behavior.failSet) return this.reply(msg.id, { ok: false, error: "存储写入失败" });
        const value = clone(msg.value);
        this.store[msg.key] = value;
        this.reply(msg.id, { ok: true, value: null });
      };
      if (this.behavior.delayMs) window.setTimeout(respond, this.behavior.delayMs);
      else respond();
      return;
    }
    if (msg.type === "verify-response") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      window.clearTimeout(pending.timer);
      if (msg.ok) pending.resolve({ ok: true, result: msg.result });
      else pending.resolve({ ok: false, message: String(msg.error || "验收脚本没有返回结果") });
    }
  }

  async ready() {
    await this.loaded;
    // 探针在 head 中先于应用执行；ping 确认通道可用
    for (let i = 0; i < 10; i++) {
      if (this.destroyed) throw new Error("验收会话已关闭");
      try {
        const res = await this.command("ping", {}, 400);
        if (res.ok) return;
      } catch {}
      await sleep(60);
    }
    throw new TimeoutError("页面没有响应验收指令");
  }

  command(name: string, payload: object, timeoutMs = 6000): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      if (this.destroyed) return reject(new Error("验收会话已关闭"));
      const id = `v${++this.seq}`;
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        reject(new TimeoutError(`页面 ${Math.round(timeoutMs / 1000)} 秒内没有响应`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.iframe.contentWindow?.postMessage({ type: "verify-command", id, command: name, payload }, "*");
    });
  }

  async snapshot(): Promise<SnapshotResult> {
    const res = await this.command("snapshot", {}, 2500);
    if (!res.ok || !res.result) throw new Error(res.message || "读取页面状态失败");
    return res.result as SnapshotResult;
  }

  async runSteps(steps: VerifyStep[]): Promise<CommandResult> {
    // 给动画/异步加载等待 + 断言轮询留足时间（多条失败断言各自会等满轮询）；单流程上限 120 秒
    const timeout = Math.min(120_000, Math.max(20_000, steps.length * 8000));
    const res = await this.command("run", { steps }, timeout);
    return res.result && typeof res.result === "object" ? (res.result as CommandResult) : res;
  }

  async capture(label: string): Promise<CheckVisual | null> {
    try {
      const res = await this.command("capture", { label }, 3500);
      return res.ok ? sanitizeCheckVisual(res.result) ?? null : null;
    } catch {
      return null;
    }
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener("message", this.onMessage);
    // 如果 iframe 还在加载阶段被人工终止，必须让 ready() 立刻失败，否则验收 Promise 会永远挂起
    try { this.rejectLoaded?.(new Error("验收会话已关闭")); } catch {}
    for (const [, p] of this.pending) {
      window.clearTimeout(p.timer);
      p.reject(new Error("验收会话已关闭"));
    }
    this.pending.clear();
    this.iframe.remove();
  }
}

type BootResult = { ok: boolean; detail?: string; errors?: string[]; snapshot?: SnapshotResult };

// 等待页面出现实际可见内容；期间如果出现未捕获错误、或加载态一直不结束就失败
async function boot(
  session: FrameSession,
  timeoutMs: number,
  opts: { settleMs?: number; requireVisible?: boolean; loadingTimeoutMs?: number } = {},
): Promise<BootResult> {
  const settleMs = opts.settleMs ?? 350;
  const requireVisible = opts.requireVisible ?? true;
  const loadingTimeoutMs = opts.loadingTimeoutMs ?? 4500;
  await session.ready();
  const start = Date.now();
  let snap: SnapshotResult | null = null;
  while (Date.now() - start < timeoutMs) {
    try {
      snap = await session.snapshot();
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : "读取页面状态失败" };
    }
    if (snap.errors.length) return { ok: false, detail: `打开时脚本报错：${snap.errors[0]}`, errors: snap.errors, snapshot: snap };
    if (snap.visible) break;
    await sleep(120);
  }
  if (!snap || !snap.visible) {
    if (requireVisible) return { ok: false, detail: "页面打开后没有任何可见内容（白屏）", snapshot: snap ?? undefined };
  }
  if (settleMs > 0) {
    await sleep(settleMs);
    try {
      snap = await session.snapshot();
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : "读取页面状态失败" };
    }
    if (snap.errors.length) return { ok: false, detail: `打开后脚本报错：${snap.errors[0]}`, errors: snap.errors, snapshot: snap };
  }
  if (requireVisible && (!snap || !snap.visible)) return { ok: false, detail: "页面打开后没有任何可见内容（白屏）", snapshot: snap ?? undefined };
  // 加载指示（aria-busy、加载中/请稍候等）必须在一定时间内消失；永久 loading 直接判页面不可用
  const loadingStart = Date.now();
  while (snap?.loading && Date.now() - loadingStart < loadingTimeoutMs) {
    await sleep(120);
    try {
      snap = await session.snapshot();
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : "读取页面状态失败", snapshot: snap ?? undefined };
    }
    if (snap?.errors?.length) return { ok: false, detail: `打开时脚本报错：${snap.errors[0]}`, errors: snap.errors, snapshot: snap };
  }
  if (snap?.loading) {
    return {
      ok: false,
      detail: `页面一直停留在加载中（仍显示「${snap.loading}」）`,
      snapshot: snap,
    };
  }
  return { ok: true, snapshot: snap ?? undefined };
}

export async function verifyCandidate(options: VerifyOptions): Promise<VerificationReport> {
  const started = Date.now();
  const checks: VerificationCheck[] = [];
  const { html, flows, projectData, onProgress, onStop, onManualVerify, onRecoverFlow, signal, conditionOnly } = options;
  let active: FrameSession | null = null;
  const mounted: FrameSession[] = [];
  const aborted = () => Boolean(signal?.aborted);
  let manualSnapshot: VerificationCheck[] = [];
  const stage = new VerifyStage(onStop, onManualVerify ? () => onManualVerify([...manualSnapshot]) : undefined);
  // 人工终止要立即生效：销毁所有验收 iframe，让正在等待探针/轮询的命令马上结束
  const onAbort = () => {
    for (const session of mounted) session.destroy();
    active = null;
    stage.destroy();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  // Safari 在后台标签页会节流定时器；页面不可见时等用户回来再开始下一项检查
  const waitUntilVisible = async () => {
    if (document.visibilityState !== "hidden" || aborted()) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        document.removeEventListener("visibilitychange", onChange);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const onChange = () => {
        if (document.visibilityState !== "hidden") done();
      };
      document.addEventListener("visibilitychange", onChange);
      signal?.addEventListener("abort", done, { once: true });
    });
  };

  const updateStageManual = (runningCheck?: VerificationCheck) => {
    manualSnapshot = [...checks, ...(runningCheck ? [runningCheck] : [])];
    stage.setManualVerifyVisible(Boolean(onManualVerify));
  };
  updateStageManual();
  const emit = (check: VerificationCheck) => {
    checks.push(check);
    updateStageManual();
    stage.setLabel(check.status === "passed" ? `已通过：${check.title}` : check.status === "failed" ? `未通过：${check.title}` : `已跳过：${check.title}`);
    onProgress?.({
      id: check.id,
      title: check.title,
      kind: check.kind,
      status: check.status,
      ...(check.detail ? { detail: check.detail } : {}),
      ...(check.flowId ? { flowId: check.flowId } : {}),
      ...(check.code ? { code: check.code } : {}),
      ...(check.progress ? { progress: check.progress } : {}),
      ...(check.blockedBy ? { blockedBy: check.blockedBy } : {}),
      ...(check.flaky ? { flaky: true } : {}),
      ...(check.issueKind ? { issueKind: check.issueKind } : {}),
      ...(check.recovery ? { recovery: check.recovery } : {}),
    });
  };
  const begin = (id: string, title: string, kind: VerificationCheck["kind"], criterion?: string, flowId?: string) => {
    stage.setLabel(`正在检查：${title}`);
    const runningCheck: VerificationCheck = { id, title, kind, status: "running", ...(criterion ? { criterion } : {}), ...(flowId ? { flowId } : {}) };
    updateStageManual(runningCheck);
    onProgress?.({ id, title, kind, status: "running", ...(criterion ? { detail: criterion } : {}), ...(flowId ? { flowId } : {}) });
  };

  const failureCode = (value: unknown): VerificationCheck["code"] => (
    value === "target" || value === "overlay" || value === "assertion" || value === "layout" || value === "app-error" || value === "timeout" || value === "verifier" || value === "unknown"
      ? value
      : undefined
  );

  const captureActive = async (label: string): Promise<CheckVisual | undefined> => {
    const session = active;
    if (!session) return undefined;
    try {
      return (await session.capture(label)) ?? undefined;
    } catch {
      return undefined;
    }
  };

  type CheckOutcome = {
    ok: boolean; detail?: string; errors?: string[]; skipped?: boolean; code?: VerificationCheck["code"]; visual?: CheckVisual;
    progress?: { passed: number; total: number }; diagnostics?: string[];
    flaky?: boolean; recovery?: RecoveryInfo;
  };
  const withFailureVisual = async <T extends CheckOutcome>(result: T): Promise<T> => {
    if (result.ok) return result;
    const visual = await captureActive(result.detail || "检查未通过");
    return visual ? { ...result, visual } : result;
  };

  const runCheck = async (
    id: string,
    title: string,
    kind: VerificationCheck["kind"],
    fn: () => Promise<CheckOutcome>,
    criterion?: string,
    flowId?: string,
    blockedBy?: string,
  ): Promise<CheckOutcome | undefined> => {
    if (aborted()) return undefined;
    await waitUntilVisible();
    if (aborted()) return undefined;
    begin(id, title, kind, criterion, flowId);
    try {
      const result = await fn();
      if (aborted()) return result;
      const baseCheck = {
        id, title, kind,
        ...(criterion ? { criterion } : {}),
        ...(flowId ? { flowId } : {}),
        ...(result.code ? { code: result.code } : {}),
        ...(result.flaky ? { flaky: true } : {}),
      };
      const issueKind = !result.ok && !result.skipped
        ? issueKindForCheck({ id: baseCheck.id, kind: baseCheck.kind, code: baseCheck.code, flaky: baseCheck.flaky })
        : undefined;
      emit({
        ...baseCheck,
        status: result.skipped ? "skipped" : result.ok ? "passed" : "failed",
        ...(result.detail ? { detail: result.detail } : {}),
        ...(result.errors?.length ? { errors: result.errors.slice(0, 3) } : {}),
        ...(result.progress ? { progress: result.progress } : {}),
        ...(result.diagnostics?.length ? { diagnostics: result.diagnostics.slice(0, 6) } : {}),
        ...(result.visual ? { visual: result.visual } : {}),
        ...(blockedBy ? { blockedBy } : {}),
        ...(result.recovery ? { recovery: result.recovery } : {}),
        ...(issueKind ? { issueKind } : {}),
      });
      return result;
    } catch (e) {
      if (aborted()) return undefined;
      const message = e instanceof Error ? e.message : "检查执行失败";
      // 页面超时或无响应按页面行为失败处理；只有验收器自身缺步骤才标 infra
      emit({
        id,
        title,
        kind,
        ...(criterion ? { criterion } : {}),
        ...(flowId ? { flowId } : {}),
        status: "failed",
        detail: message,
        ...(blockedBy ? { blockedBy } : {}),
      });
      return { ok: false, detail: message };
    }
  };

  const mount = async (
    store: Record<string, unknown>,
    behavior: Partial<StorageBehavior> = {},
    viewport: { width: number; height: number } = { width: 1280, height: 800 },
  ) => {
    active?.destroy();
    stage.setViewport(viewport.width, viewport.height);
    active = new FrameSession(html, store, { delayMs: 0, failGet: false, failSet: false, ...behavior }, stage.screen, viewport);
    mounted.push(active);
    await active.ready();
    return active;
  };

  const focusSet = new Set((options.focusFlowIds ?? []).filter((id): id is string => typeof id === "string" && Boolean(id)));
  const focusFlows = flows.filter((flow) => focusSet.has(flow.id));
  const otherFlows = flows.filter((flow) => !focusSet.has(flow.id));
  const targeted = focusFlows.length > 0;
  let stoppedIncomplete = false;

  const runOpen = async () => {
    // 通用检查一：空数据立即打开（定向轮也始终先确认页面能打开）；
    // 首次失败会在全新 iframe 重试一次，只有连续失败才确认为页面不可用，避免一次性抖动误拦。
    await runCheck("open", "打开后正常显示", "generic", async () => {
      const firstSession = await mount({});
      const first = await boot(firstSession, 3000);
      if (first.ok || aborted()) {
        return withFailureVisual({ ...first, detail: first.ok ? (first.snapshot?.title ? `标题：${first.snapshot.title}` : undefined) : first.detail });
      }
      const secondSession = await mount({});
      const second = await boot(secondSession, 3000);
      if (second.ok) {
        return withFailureVisual({ ...second, ok: true, flaky: true, detail: "首次打开失败，重试后正常" });
      }
      return withFailureVisual({
        ...second,
        detail: `连续 2 次打开失败：${second.detail || first.detail || "页面无法打开"}`,
      });
    });
  };

  const seedEntries = projectData ? Object.entries(projectData) : [];
  const runOtherGeneric = async () => {
    // 通用检查二：存储响应慢时不能一直空白
    await runCheck("slow-storage", "存储较慢时仍能显示", "generic", async () => {
      const session = await mount({}, { delayMs: 900 });
      const result = await boot(session, 4500, { settleMs: 1300 });
      return withFailureVisual({ ...result, detail: result.ok ? undefined : result.detail });
    });

    // 通用检查三：存储读写失败时仍应显示可用界面（应用需自行兜底）
    await runCheck("storage-error", "存储读写失败时仍能使用", "generic", async () => {
      const session = await mount({}, { failGet: true, failSet: true });
      const result = await boot(session, 3000);
      return withFailureVisual({ ...result, detail: result.ok ? undefined : result.detail });
    });

    // 通用检查四：带当前项目已有数据打开（有数据才跑）；连续失败才确认为不可用
    await runCheck("existing-data", "已有数据时正常打开", "generic", async () => {
      if (!seedEntries.length) return { ok: true, skipped: true, detail: "项目还没有已保存的数据" };
      const firstSession = await mount(clone(projectData ?? {}));
      const first = await boot(firstSession, 3000);
      if (first.ok || aborted()) return withFailureVisual({ ...first, detail: first.ok ? undefined : first.detail });
      const secondSession = await mount(clone(projectData ?? {}));
      const second = await boot(secondSession, 3000);
      if (second.ok) {
        return withFailureVisual({ ...second, ok: true, flaky: true, detail: "首次带已有数据打开失败，重试后正常" });
      }
      return withFailureVisual({
        ...second,
        detail: `连续 2 次带已有数据打开失败：${second.detail || first.detail || "页面无法正常打开"}`,
      });
    });
  };

  type FlowFailure = { stepIndex: number; message: string; code?: string; actual?: string; label?: string; diagnostics?: string[] };
  type FlowResult = {
    ok: boolean; detail?: string; errors?: string[]; code?: VerificationCheck["code"]; failures?: FlowFailure[]; visual?: CheckVisual;
    progress?: { passed: number; total: number }; diagnostics?: string[]; setupFailedAt?: number;
    flaky?: boolean; recovery?: RecoveryInfo; failedStepIndex?: number; pageState?: unknown;
  };
  const capturePageState = async (session: FrameSession): Promise<unknown> => {
    try {
      return await session.snapshot();
    } catch {
      return undefined;
    }
  };
  const flowVisual = (raw: unknown, batch: { step: VerifyStep; index: number }[]): CheckVisual | undefined => {
    const clean = sanitizeCheckVisual(raw);
    if (!clean) return undefined;
    const highlights = clean.highlights.map((h) => {
      if (!h.step) return h;
      const original = batch[h.step - 1]?.index;
      return original === undefined ? h : { ...h, step: original + 1 };
    });
    return { ...clean, highlights };
  };
  const runFlowOnce = async (flow: AcceptanceFlow): Promise<FlowResult> => {
    if (aborted()) throw new Error("已停止验收");
    const setupCount = setupStepCount(flow);
    const flowViewport = flow.viewport === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 800 };
    const store: Record<string, unknown> = {};
    let session = await mount(store, {}, flowViewport);
    const flowAssertionsTotal = Math.max(1, flow.steps.filter(isAssertionStep).length);
    let assertionsPassed = 0;
    const progress = () => ({ passed: Math.min(flowAssertionsTotal, assertionsPassed), total: flowAssertionsTotal });
    let pendingSteps = flow.steps.map((step, index) => ({ step, index }));
    while (pendingSteps.length) {
      const reloadAt = pendingSteps.findIndex((x) => x.step.act === "reload");
      const batch = reloadAt < 0 ? pendingSteps : pendingSteps.slice(0, reloadAt);
      if (batch.length) {
        const res = await session.runSteps(batch.map((x) => x.step));
        assertionsPassed += Number.isFinite(res.assertionsPassed) ? Math.max(0, Number(res.assertionsPassed)) : 0;
        if (!res.ok) {
          let detail = "";
          if (res.failures && res.failures.length > 1) {
            // 同一流程有多条断言未通过时一次列全，修复模型才能同时处理，不会修一条露一条
            detail = res.failures.map((failure) => {
              const failed = batch[failure.stepIndex] ?? batch[batch.length - 1];
              const action = failure.label || describeStep(failed.step);
              return `第 ${failed.index + 1} 步「${action}」未通过：${failure.message || "页面没有达到预期"}`;
            }).join("；");
            if (res.actual) detail += `（${res.actual}）`;
          } else {
            const failed = batch[res.stepIndex ?? 0] ?? batch[batch.length - 1];
            const action = res.label || describeStep(failed.step);
            detail = `第 ${failed.index + 1} 步「${action}」未通过：${res.message || "页面没有达到预期"}${
              res.actual ? `（${res.actual}）` : ""
            }`;
          }
          const visual = flowVisual(res.visual, batch);
          const diagnostics = res.diagnostics?.length
            ? res.diagnostics
            : (res.failures ?? []).flatMap((f) => f.diagnostics ?? []).slice(0, 6);
          const failedBatchIndex = res.failures && res.failures.length > 0
            ? (res.failures[0].stepIndex ?? 0)
            : (res.stepIndex ?? 0);
          const failedGlobalIndex = batch[failedBatchIndex]?.index ?? batch[batch.length - 1]?.index ?? 0;
          const pageState = await capturePageState(session);
          return {
            ok: false, detail: detail.slice(0, 1200), errors: res.errors, code: failureCode(res.code), failures: res.failures,
            progress: progress(), ...(diagnostics.length ? { diagnostics } : {}), ...(visual ? { visual } : {}),
            failedStepIndex: failedGlobalIndex, ...(pageState ? { pageState } : {}),
            ...(failedGlobalIndex < setupCount ? { setupFailedAt: failedGlobalIndex } : {}),
          };
        }
        // 流式操作后留一点时间让异步保存落地
        await sleep(80);
      }
      if (reloadAt < 0) break;
      const reloadStep = pendingSteps[reloadAt];
      await sleep(120);
      active?.destroy();
      session = await mount(store, {}, flowViewport);
      const booted = await boot(session, 3000);
      if (!booted.ok) {
        const visual = await session.capture(`第 ${reloadStep.index + 1} 步「刷新页面」未通过`);
        const pageState = await capturePageState(session);
        return {
          ok: false,
          detail: `第 ${reloadStep.index + 1} 步「刷新页面」未通过：${booted.detail || "刷新后页面异常"}`,
          errors: booted.errors,
          code: booted.errors?.length ? "app-error" : "assertion",
          progress: progress(),
          ...(visual ? { visual } : {}),
          failedStepIndex: reloadStep.index, ...(pageState ? { pageState } : {}),
          ...(reloadStep.index < setupCount ? { setupFailedAt: reloadStep.index } : {}),
        };
      }
      pendingSteps = pendingSteps.slice(reloadAt + 1);
    }
    // 流程末尾再确认一次没有延迟报错
    const end = await session.snapshot();
    if (end.errors.length) {
      const visual = await session.capture("操作结束后脚本报错");
      const failedStepIndex = Math.max(0, flow.steps.length - 1);
      return { ok: false, detail: `操作结束后脚本报错：${end.errors[0]}`, errors: end.errors, code: "app-error", progress: progress(), ...(visual ? { visual } : {}), failedStepIndex, pageState: end };
    }
    return { ok: true, progress: { passed: flowAssertionsTotal, total: flowAssertionsTotal } };
  };

  const recoverableCode = (code?: VerificationCheck["code"]) => (
    code === "assertion" || code === "target" || code === "overlay" || code === "timeout" || code === "verifier"
  );

  // 逐条执行验收流程；每条流程从空存储开始，reload 时保留本次写入的测试数据。
  // 失败处理顺序：
  // 1. 可恢复类失败先全新 iframe 复跑：两次都失败才算稳定失败；第二次通过则跑第三次分辨偶发通过/失败；
  // 2. 稳定失败再走运行时观察-恢复：只允许在失败步骤前插入中间操作，断言冻结；恢复成功后从头重放；
  // 3. 恢复失败或无恢复建议时按问题保留，交用户人工回归（不再触发自动改应用）。
  const runFlow = async (flow: AcceptanceFlow): Promise<FlowResult> => {
    const id = `flow-${flow.id}`;
    const result = await runCheck(id, flow.title, "flow", async () => {
      let activeFlow = flow;
      const first = await runFlowOnce(activeFlow);
      if (first.ok || aborted()) return first;
      let confirmed: FlowResult = first;
      if (recoverableCode(first.code)) {
        const second = await runFlowOnce(activeFlow);
        if (aborted()) return second;
        if (second.ok) {
          const third = await runFlowOnce(activeFlow);
          if (aborted()) return third;
          if (third.ok) {
            return { ...third, ok: true, flaky: true, detail: "首次运行未通过，重跑后通过（可能偶发）", progress: third.progress };
          }
          confirmed = {
            ...third,
            flaky: true,
            detail: `${third.detail || "未通过"}（重跑 3 次中 2 次失败，可能不稳定）`.slice(0, 1200),
          };
        } else {
          confirmed = second;
        }
      }
      let recoveryAttempts = 0;
      let recoveryActions = 0;
      let lastRecoveryReason = "";
      while (recoverableCode(confirmed.code) && onRecoverFlow && recoveryAttempts < 2 && !aborted()) {
        const failedStepIndex = confirmed.failedStepIndex;
        if (failedStepIndex === undefined || failedStepIndex < 0 || failedStepIndex >= activeFlow.steps.length) break;
        recoveryAttempts++;
        let suggestion: RecoverySuggestion = null;
        try {
          suggestion = await onRecoverFlow({
            flow: activeFlow,
            failure: {
              code: confirmed.code,
              detail: confirmed.detail,
              failedStepIndex,
              stepDesc: activeFlow.steps[failedStepIndex]?.desc || describeStep(activeFlow.steps[failedStepIndex]),
              ...(confirmed.pageState !== undefined ? { pageState: confirmed.pageState } : {}),
            },
            round: recoveryAttempts - 1,
          });
        } catch {
          suggestion = null;
        }
        if (aborted()) break;
        const actions = Array.isArray(suggestion?.actions) ? suggestion!.actions.slice(0, 3) : [];
        if (!actions.length) {
          lastRecoveryReason = suggestion?.reason || "";
          break;
        }
        recoveryActions += actions.length;
        lastRecoveryReason = suggestion?.reason || "";
        const failedPhase = activeFlow.steps[failedStepIndex]?.phase;
        const inserted = failedPhase === "setup" ? actions.map((action) => ({ ...action, phase: "setup" as const })) : actions;
        activeFlow = {
          ...activeFlow,
          steps: [
            ...activeFlow.steps.slice(0, failedStepIndex),
            ...inserted,
            ...activeFlow.steps.slice(failedStepIndex),
          ],
        };
        const rerun = await runFlowOnce(activeFlow);
        if (aborted()) return rerun;
        if (rerun.ok) {
          return {
            ...rerun,
            ok: true,
            detail: `验收流程经运行时恢复后通过${lastRecoveryReason ? `（${lastRecoveryReason}）` : ""}`.slice(0, 1200),
            recovery: { attempted: true, applied: true, attempts: recoveryAttempts, actions: recoveryActions, ...(lastRecoveryReason ? { reason: lastRecoveryReason } : {}) },
          };
        }
        confirmed = rerun;
      }
      const recovery: RecoveryInfo | undefined = recoveryAttempts > 0
        ? {
          attempted: true,
          applied: false,
          attempts: recoveryAttempts,
          ...(recoveryActions ? { actions: recoveryActions } : {}),
          ...(lastRecoveryReason ? { reason: lastRecoveryReason } : {}),
        }
        : undefined;
      const recoverySuffix = recoveryAttempts > 0
        ? `（已尝试自动恢复验收流程${lastRecoveryReason ? `：${lastRecoveryReason}` : ""}）`
        : "";
      return {
        ...confirmed,
        ...(recovery ? { recovery } : {}),
        ...(recoverySuffix ? { detail: `${confirmed.detail || "未通过"}${recoverySuffix}`.slice(0, 1200) } : {}),
      };
    }, flow.criterion, flow.id);
    return result ?? { ok: false };
  };

  // 前置步骤失败记录：后续流程只要共享同一段前置能力，就标记为未执行（被前置阻塞），不再重复跑、重复报错
  const failedSetupStages = new Map<string, { flowId: string; title: string }>();
  const setupBlocker = (flow: AcceptanceFlow): { flowId: string; title: string } | null => {
    const count = setupStepCount(flow);
    for (let i = 0; i < count; i++) {
      const hit = failedSetupStages.get(setupStageKey(flow, i));
      if (hit) return hit;
    }
    return null;
  };
  const runFlowWithDeps = async (flow: AcceptanceFlow) => {
    const blocker = setupBlocker(flow);
    if (blocker) {
      const id = `flow-${flow.id}`;
      await runCheck(id, flow.title, "flow", async () => ({
        ok: false,
        skipped: true,
        detail: `前置步骤「${blocker.title}」失败，未执行`,
      }), flow.criterion, flow.id, blocker.flowId);
      return;
    }
    const result = await runFlow(flow);
    const setupCount = setupStepCount(flow);
    if (!result.ok && result.setupFailedAt !== undefined && setupCount > 0) {
      failedSetupStages.set(setupStageKey(flow, result.setupFailedAt), { flowId: flow.id, title: flow.title });
    }
  };

  try {
    await runOpen();
    if (aborted()) {
      if (targeted) stoppedIncomplete = true;
    } else if (targeted) {
      const openFailed = checks.some((c) => c.id === "open" && c.status === "failed");
      // 条件下只核对反馈条件：即使当前版本一打开就报错，也要继续跑条件流程，
      // 让基线得到“条件未满足（页面报错）”的失败报告，而不是无法核对而停下。
      if (openFailed && !conditionOnly) {
        stoppedIncomplete = true;
      } else {
        for (const flow of focusFlows) {
          if (aborted()) break;
          await runFlowWithDeps(flow);
        }
        const focusFailed = focusFlows.some((flow) => {
          const check = checks.find((c) => c.id === `flow-${flow.id}`);
          return !check || check.status === "failed";
        });
        if (focusFailed || aborted()) {
          stoppedIncomplete = true;
        } else if (!conditionOnly) {
          await runOtherGeneric();
          for (const flow of otherFlows) {
            if (aborted()) break;
            await runFlowWithDeps(flow);
          }
        }
      }
    } else {
      // 页面打不开/永久 loading 时不再继续跑其他通用检查和流程，避免无意义等待和级联失败
      const openFailed = checks.some((c) => c.id === "open" && c.status === "failed");
      if (!openFailed) {
        await runOtherGeneric();
        if (!flows.length) {
          emit({
            id: "no-flows",
            title: "缺少可执行的验收流程",
            kind: "infra",
            status: "failed",
            detail: "没有拿到操作与断言步骤，无法确认核心功能是否真的可用",
          });
        }
        for (const flow of flows) {
          if (aborted()) break;
          await runFlowWithDeps(flow);
        }
      } else {
        // 页面打不开时跳过流程，但仍保留“未执行”的流程占位，避免只人工关闭打开检查就误判为通过
        for (const flow of flows) {
          emit({
            id: `flow-${flow.id}`,
            title: flow.title,
            kind: "flow",
            ...(flow.criterion ? { criterion: flow.criterion } : {}),
            flowId: flow.id,
            status: "skipped",
            detail: "页面打开失败，未执行",
          });
        }
      }
    }
  } catch (e) {
    if (!aborted()) {
      emit({
        id: "verify-runner",
        title: "自动验收运行失败",
        kind: "infra",
        status: "failed",
        detail: e instanceof Error ? e.message : "验收器异常",
      });
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    for (const session of mounted) session.destroy();
    stage.destroy();
  }

  const incomplete = targeted && stoppedIncomplete;
  const verdict = computeVerdict(checks);
  const ok = verdict === "passed";
  const note = incomplete
    ? (conditionOnly ? "仅检查了反馈条件" : "仅验证了重点流程，其他检查尚未运行")
    : conditionOnly ? "仅检查了反馈条件" : checks.some((c) => c.id === "no-flows") ? "自动验证流程未生成，仅完成基础检查，请以人工走查为准" : undefined;
  return {
    ok,
    verdict,
    durationMs: Date.now() - started,
    flowsCount: flows.length,
    checks,
    ...(incomplete ? { incomplete: true } : {}),
    ...(note ? { note } : {}),
  };
}
