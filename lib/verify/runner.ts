import { computeVerdict, describeStep, sanitizeCheckVisual, type AcceptanceFlow, type CheckVisual, type VerificationCheck, type VerificationReport, type VerifyStep } from "./spec";
import { withVerifyRuntime } from "./probe";

type CheckStatus = VerificationCheck["status"];
type Progress = { id: string; title: string; kind: VerificationCheck["kind"]; status: CheckStatus; detail?: string; flowId?: string };

export type VerifyOptions = {
  html: string;
  flows: AcceptanceFlow[];
  // 当前项目已保存的数据，用于验证“带数据打开不崩”；不会写回
  projectData?: Record<string, unknown> | null;
  // 修复轮定向验证：先只跑这些上轮失败的流程；失败立即返回不完整报告，通过后再补跑剩余检查
  focusFlowIds?: string[];
  // 验收小窗里的“终止”按钮：人工看到问题时立即中止本次自动验收
  onStop?: () => void;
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
  failures?: { stepIndex: number; message: string; code?: string; actual?: string; label?: string }[];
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
  private readonly onResize = () => this.resize();

  constructor(onStop?: () => void) {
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

  private resize() {
    const width = this.slot.clientWidth;
    if (width > 0) this.screen.style.transform = `scale(${width / 1280})`;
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

  constructor(html: string, store: Record<string, unknown>, behavior: StorageBehavior, mountTarget: HTMLElement) {
    this.store = store;
    this.behavior = behavior;
    this.iframe = document.createElement("iframe");
    this.iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-modals");
    this.iframe.setAttribute("aria-hidden", "true");
    this.iframe.tabIndex = -1;
    this.iframe.title = "自动验收";
    // 挂到可见的验收小窗里（按比例缩放），页面内仍是 1280×800 布局
    Object.assign(this.iframe.style, {
      width: "1280px",
      height: "800px",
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

// 等待页面出现实际可见内容；期间如果出现未捕获错误就失败
async function boot(session: FrameSession, timeoutMs: number, opts: { settleMs?: number; requireVisible?: boolean } = {}): Promise<BootResult> {
  const settleMs = opts.settleMs ?? 350;
  const requireVisible = opts.requireVisible ?? true;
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
  return { ok: true, snapshot: snap ?? undefined };
}

export async function verifyCandidate(options: VerifyOptions): Promise<VerificationReport> {
  const started = Date.now();
  const checks: VerificationCheck[] = [];
  const { html, flows, projectData, onProgress, onStop, signal } = options;
  let active: FrameSession | null = null;
  const mounted: FrameSession[] = [];
  const aborted = () => Boolean(signal?.aborted);
  const stage = new VerifyStage(onStop);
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

  const emit = (check: VerificationCheck) => {
    checks.push(check);
    stage.setLabel(check.status === "passed" ? `已通过：${check.title}` : check.status === "failed" ? `未通过：${check.title}` : `已跳过：${check.title}`);
    onProgress?.({
      id: check.id,
      title: check.title,
      kind: check.kind,
      status: check.status,
      ...(check.detail ? { detail: check.detail } : {}),
      ...(check.flowId ? { flowId: check.flowId } : {}),
    });
  };
  const begin = (id: string, title: string, kind: VerificationCheck["kind"], criterion?: string, flowId?: string) => {
    stage.setLabel(`正在检查：${title}`);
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

  type CheckOutcome = { ok: boolean; detail?: string; errors?: string[]; skipped?: boolean; code?: VerificationCheck["code"]; visual?: CheckVisual };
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
  ) => {
    if (aborted()) return;
    await waitUntilVisible();
    if (aborted()) return;
    begin(id, title, kind, criterion, flowId);
    try {
      const result = await fn();
      if (aborted()) return;
      emit({
        id,
        title,
        kind,
        ...(criterion ? { criterion } : {}),
        ...(flowId ? { flowId } : {}),
        status: result.skipped ? "skipped" : result.ok ? "passed" : "failed",
        ...(result.detail ? { detail: result.detail } : {}),
        ...(result.errors?.length ? { errors: result.errors.slice(0, 3) } : {}),
        ...(result.code ? { code: result.code } : {}),
        ...(result.visual ? { visual: result.visual } : {}),
      });
    } catch (e) {
      if (aborted()) return;
      const message = e instanceof Error ? e.message : "检查执行失败";
      // 页面超时或无响应按页面行为失败处理；只有验收器自身缺步骤才标 infra
      emit({
        id,
        title,
        kind,
        ...(criterion ? { criterion } : {}),
        status: "failed",
        detail: message,
      });
    }
  };

  const mount = async (store: Record<string, unknown>, behavior: Partial<StorageBehavior> = {}) => {
    active?.destroy();
    active = new FrameSession(html, store, { delayMs: 0, failGet: false, failSet: false, ...behavior }, stage.screen);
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
    // 通用检查一：空数据立即打开（定向轮也始终先确认页面能打开）
    await runCheck("open", "打开后正常显示", "generic", async () => {
      const session = await mount({});
      const result = await boot(session, 3000);
      return withFailureVisual({ ...result, detail: result.ok ? (result.snapshot?.title ? `标题：${result.snapshot.title}` : undefined) : result.detail });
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

    // 通用检查四：带当前项目已有数据打开（有数据才跑）
    await runCheck("existing-data", "已有数据时正常打开", "generic", async () => {
      if (!seedEntries.length) return { ok: true, skipped: true, detail: "项目还没有已保存的数据" };
      const session = await mount(clone(projectData ?? {}));
      const result = await boot(session, 3000);
      return withFailureVisual({ ...result, detail: result.ok ? undefined : result.detail });
    });
  };

  type FlowFailure = { stepIndex: number; message: string; code?: string; actual?: string; label?: string };
  type FlowResult = { ok: boolean; detail?: string; errors?: string[]; code?: VerificationCheck["code"]; failures?: FlowFailure[]; visual?: CheckVisual };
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
    const store: Record<string, unknown> = {};
    let session = await mount(store);
    let pendingSteps = flow.steps.map((step, index) => ({ step, index }));
    while (pendingSteps.length) {
      const reloadAt = pendingSteps.findIndex((x) => x.step.act === "reload");
      const batch = reloadAt < 0 ? pendingSteps : pendingSteps.slice(0, reloadAt);
      if (batch.length) {
        const res = await session.runSteps(batch.map((x) => x.step));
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
          return { ok: false, detail: detail.slice(0, 1200), errors: res.errors, code: failureCode(res.code), failures: res.failures, ...(visual ? { visual } : {}) };
        }
        // 流式操作后留一点时间让异步保存落地
        await sleep(80);
      }
      if (reloadAt < 0) break;
      const reloadStep = pendingSteps[reloadAt];
      await sleep(120);
      active?.destroy();
      session = await mount(store);
      const booted = await boot(session, 3000);
      if (!booted.ok) {
        const visual = await session.capture(`第 ${reloadStep.index + 1} 步「刷新页面」未通过`);
        return {
          ok: false,
          detail: `第 ${reloadStep.index + 1} 步「刷新页面」未通过：${booted.detail || "刷新后页面异常"}`,
          errors: booted.errors,
          code: booted.errors?.length ? "app-error" : "assertion",
          ...(visual ? { visual } : {}),
        };
      }
      pendingSteps = pendingSteps.slice(reloadAt + 1);
    }
    // 流程末尾再确认一次没有延迟报错
    const end = await session.snapshot();
    if (end.errors.length) {
      const visual = await session.capture("操作结束后脚本报错");
      return { ok: false, detail: `操作结束后脚本报错：${end.errors[0]}`, errors: end.errors, code: "app-error", ...(visual ? { visual } : {}) };
    }
    return { ok: true };
  };

  // 逐条执行验收流程；每条流程从空存储开始，reload 时保留本次写入的测试数据。
  // 超时/元素没来得及出现这类瞬时失败，在全新 iframe 里重跑一次再判定，避免单次抖动误伤。
  const runFlow = async (flow: AcceptanceFlow) => {
    const id = `flow-${flow.id}`;
    await runCheck(id, flow.title, "flow", async () => {
      const first = await runFlowOnce(flow);
      if (first.ok || aborted()) return first;
      if (first.code === "timeout" || first.code === "target") {
        const second = await runFlowOnce(flow);
        if (second.ok) return { ok: true, detail: "首次运行未通过，重跑一次后通过" };
        return second;
      }
      return first;
    }, flow.criterion, flow.id);
  };

  try {
    await runOpen();
    if (aborted()) {
      if (targeted) stoppedIncomplete = true;
    } else if (targeted) {
      const openFailed = checks.some((c) => c.id === "open" && c.status === "failed");
      if (openFailed) {
        stoppedIncomplete = true;
      } else {
        for (const flow of focusFlows) {
          if (aborted()) break;
          await runFlow(flow);
        }
        const focusFailed = focusFlows.some((flow) => {
          const check = checks.find((c) => c.id === `flow-${flow.id}`);
          return !check || check.status === "failed";
        });
        if (focusFailed || aborted()) {
          stoppedIncomplete = true;
        } else {
          await runOtherGeneric();
          for (const flow of otherFlows) {
            if (aborted()) break;
            await runFlow(flow);
          }
        }
      }
    } else {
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
        await runFlow(flow);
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
  const verdict = incomplete ? "blocked" : computeVerdict(checks);
  const ok = verdict === "passed";
  const note = incomplete
    ? "仅验证了重点流程，其他检查尚未运行"
    : checks.some((c) => c.id === "no-flows") ? "缺少可执行验收流程，仅完成通用检查" : undefined;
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
