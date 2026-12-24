"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CheckCircle2, CircleAlert, X } from "lucide-react";
import CandidatePreviewDialog from "./workspace/CandidatePreviewDialog";
import Composer from "./workspace/Composer";
import HomeWelcome from "./workspace/HomeWelcome";
import PreviewPane from "./workspace/PreviewPane";
import Sidebar from "./workspace/Sidebar";
import Thread from "./workspace/Thread";
import { buildTurns } from "./workspace/turns";
import { useAppBridge } from "./workspace/useAppBridge";
import type {
  CandidatePayload,
  LiveRun,
  LiveVerification,
  PlanStep,
  Project,
  ProjectDetail,
  Run,
  RunKind,
  Seed,
  Version,
} from "./workspace/types";
import { cn } from "./workspace/utils";
import { verifyCandidate } from "@/lib/verify/runner";
import { conditionProgress, hasNewBreakage, hasRegressionFailure, type AcceptanceFlow, type VerificationCheck, type VerificationReport } from "@/lib/verify/spec";

type OnEvent = (event: string, data: Record<string, unknown>) => void;

const SIDEBAR_KEY = "atoms:sidebar-collapsed";
const sidebarListeners = new Set<() => void>();
function subscribeSidebar(cb: () => void) {
  sidebarListeners.add(cb);
  return () => { sidebarListeners.delete(cb); };
}
function getSidebarSnapshot() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "1";
  } catch {
    return false;
  }
}
const getSidebarServerSnapshot = () => false;

export default function Workspace() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [seeds, setSeeds] = useState<Seed[]>([]);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [composer, setComposer] = useState("");
  const [planDraft, setPlanDraft] = useState<PlanStep[] | null>(null);
  const [viewVersionId, setViewVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [runId, setRunId] = useState("");
  const [activeKind, setActiveKind] = useState<RunKind | null>(null);
  const [steps, setSteps] = useState<PlanStep[]>([]);
  const [chars, setChars] = useState(0);
  const [liveUserText, setLiveUserText] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [appError, setAppError] = useState("");
  const [liveVerification, setLiveVerification] = useState<LiveVerification | null>(null);
  const [waivingCheckId, setWaivingCheckId] = useState<string | null>(null);
  const [confirmingManual, setConfirmingManual] = useState(false);
  const [manualCandidate, setManualCandidate] = useState<{ runId: string; html: string } | null>(null);
  const [manualSavingId, setManualSavingId] = useState<string | null>(null);
  const [manualSavingRunId, setManualSavingRunId] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<Version | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sidebarCollapsed = useSyncExternalStore(subscribeSidebar, getSidebarSnapshot, getSidebarServerSnapshot);
  const [mobileTab, setMobileTab] = useState<"chat" | "preview">("chat");

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const appData = useRef<Record<string, unknown>>({});
  const verifyAbort = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef("");
  const cancelPromiseRef = useRef<Promise<unknown> | null>(null);
  const resumedCandidates = useRef<Set<string>>(new Set());
  const activeCandidateRef = useRef<CandidatePayload | null>(null);
  const verificationProgressRef = useRef<VerificationCheck[]>([]);
  const manualRequestRef = useRef<{ candidateId: string; checks: VerificationCheck[] } | null>(null);
  const repairWaitRef = useRef<{ runId: string; candidate: CandidatePayload; checks: VerificationCheck[] } | null>(null);
  const manualSavedRef = useRef<{ runId: string; candidateId: string; promise: Promise<{ ok: boolean; message?: string }> } | null>(null);
  const postOpenNoticeRef = useRef("");

  const refresh = useCallback(async () => {
    const res = await fetch("/api/projects");
    if (res.ok) setProjects((await res.json()).projects);
  }, []);

  const open = useCallback(async (id: string) => {
    setNotice("");
    setAppError("");
    setLiveVerification(null);
    setManualCandidate(null);
    setSteps([]);
    setRunId("");
    activeRunIdRef.current = "";
    setActiveKind(null);
    setLiveUserText(null);
    setChars(0);
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    activeCandidateRef.current = null;
    verificationProgressRef.current = [];
    manualRequestRef.current = null;
    repairWaitRef.current = null;
    manualSavedRef.current = null;
    setManualSavingId(null);
    setManualSavingRunId(null);
    setPlanDraft(null);
    setViewVersionId(null);
    setShowCode(false);
    setRollbackTarget(null);
    setComposer("");
    history.replaceState(null, "", id ? `#${id}` : location.pathname);
    if (!id) {
      appData.current = {};
      setDetail(null);
      return;
    }
    const [res, dataRes] = await Promise.all([
      fetch(`/api/projects/${id}`),
      fetch(`/api/projects/${id}/data`),
    ]);
    const data: ProjectDetail | null = res.ok ? await res.json() : null;
    // 先备好应用数据再渲染预览，避免应用读到空值后覆盖已保存的数据
    appData.current = dataRes.ok ? ((await dataRes.json()).data ?? {}) : {};
    setDetail(data);
    if (data && data.versions.length === 0) {
      // 生成被停止时恢复可编辑计划，避免卡在“等待确认”却不能改；真实失败则保留失败步骤与重试入口
      const generated = data.runs.some((r) => r.kind === "generate" && r.status === "succeeded");
      const failedGenerate = [...data.runs].reverse().find((r) => r.kind === "generate" && r.status === "failed");
      const lastPlan = [...data.runs].reverse().find((r) => r.kind === "plan" && r.status === "succeeded" && r.steps.length >= 2);
      if (!generated && lastPlan && (!failedGenerate || failedGenerate.error === "已停止生成")) setPlanDraft(lastPlan.steps);
    }
  }, []);

  const projectId = detail?.project.id;
  const reportAppError = useCallback((message: string) => {
    setAppError(message);
    if (projectId) fetch(`/api/projects/${projectId}/errors`, { method: "POST", body: JSON.stringify({ message }) }).catch(() => {});
  }, [projectId]);
  useAppBridge({
    iframeRef,
    dataRef: appData,
    enabled: !!projectId,
    putUrl: projectId ? `/api/projects/${projectId}/data` : "",
    onAppError: reportAppError,
  });

  useEffect(() => {
    const timer = setTimeout(() => { refresh(); open(location.hash.slice(1)); }, 0);
    return () => clearTimeout(timer);
  }, [refresh, open]);

  useEffect(() => {
    fetch("/api/seeds").then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.seeds) setSeeds(d.seeds); }).catch(() => {});
  }, []);

  function toggleSidebarCollapsed() {
    try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? "0" : "1"); } catch {}
    sidebarListeners.forEach((cb) => cb());
  }

  useEffect(() => {
    if (!rollbackTarget) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setRollbackTarget(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rollbackTarget]);

  // 取消请求去重并记住 Promise：验收 abort 与刷新项目状态存在并发，
  // 刷新前必须等取消接口落库，否则项目详情会读到 running 任务并一直显示 loading 卡片
  function cancelActiveRun(runIdOverride?: string): Promise<unknown> {
    const target = runIdOverride || activeRunIdRef.current || runId;
    if (!target) return Promise.resolve();
    if (!cancelPromiseRef.current) {
      cancelPromiseRef.current = fetch(`/api/runs/${target}/cancel`, { method: "POST" }).catch(() => {});
    }
    return cancelPromiseRef.current;
  }

  type StreamState = {
    failure: string;
    finished: boolean;
    streamReported: boolean;
    candidate?: CandidatePayload;
  };

  // 读取一次 SSE（生成 / 修复共用）；candidate 事件表示“有候选等待浏览器验收”，不是最终版本
  async function readRunStream(
    res: Response,
    opts: { appendSteps: boolean; onEvent?: OnEvent },
  ): Promise<StreamState> {
    const state: StreamState = { failure: "", finished: false, streamReported: false };
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => null);
      state.failure = data?.error ?? "请求失败";
      // 请求根本没启动（限流/上一个任务未结束等）没有持久化记录，需要在界面上提示
      state.streamReported = false;
      state.finished = true;
      return state;
    }
    let buffer = "";
    const processText = (text: string) => {
      buffer += text;
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const [, event, json] = block.match(/^event: (\w+)\ndata: (.*)$/) ?? [];
        if (!event) continue;
        const data = JSON.parse(json);
        if (event === "run") {
          activeRunIdRef.current = String(data.id);
          setRunId(data.id);
        }
        if (event === "step") {
          if (opts.appendSteps) setSteps((s) => [...s, { title: String(data.text) }]);
          setChars(0);
        }
        if (event === "step_progress" && typeof data.index === "number") {
          const index = data.index as number;
          setSteps((prev) => prev.map((s, i) => (s.status === "failed" ? s
            : { ...s, status: i < index ? "success" as const : i === index ? "running" as const : "pending" as const })));
          setChars(0);
        }
        if (event === "step_failed" && typeof data.index === "number") {
          const index = data.index as number;
          setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, status: "failed" as const } : s)));
        }
        if (event === "step_retrying" && typeof data.index === "number") {
          const index = data.index as number;
          setSteps((prev) => prev.map((s, i) => (i === index ? { ...s, status: "retrying" as const } : s)));
        }
        if (event === "delta") setChars((n) => n + data.length);
        if (event === "candidate") {
          const candidate = data as unknown as CandidatePayload;
          state.candidate = candidate;
          setLiveVerification({ status: "running", progress: [], ...(candidate.note ? { note: candidate.note } : {}) });
        }
        if (event === "error") { state.failure = data.message; state.finished = true; state.streamReported = true; }
        if (event === "done") state.finished = true;
        opts.onEvent?.(event, data);
      }
    };
    try {
      // Safari 没有 ReadableStream.pipeThrough，用 getReader 手动读并解码（兼容各版本 Safari）
      if (typeof res.body.getReader !== "function") {
        processText(await res.text());
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            processText(decoder.decode(value, { stream: true }));
          }
          processText(decoder.decode());
          if (buffer.trim()) processText("\n\n");
        } finally {
          try { reader.releaseLock(); } catch {}
        }
      }
    } catch (e) {
      state.failure = e instanceof Error ? e.message : "连接中断";
    }
    if (!state.finished && !state.failure && !state.candidate) state.failure = "连接中断，稍后刷新查看结果";
    return state;
  }

  function checkFromProgress(p: {
    id: string; title: string; kind: VerificationCheck["kind"]; status: VerificationCheck["status"]; detail?: string;
    flowId?: string; code?: VerificationCheck["code"]; progress?: { passed: number; total: number }; blockedBy?: string;
  }): VerificationCheck {
    return {
      id: p.id, title: p.title, kind: p.kind, status: p.status,
      ...(p.detail ? { detail: p.detail } : {}),
      ...(p.flowId ? { flowId: p.flowId } : {}),
      ...(p.code ? { code: p.code } : {}),
      ...(p.progress ? { progress: p.progress } : {}),
      ...(p.blockedBy ? { blockedBy: p.blockedBy } : {}),
    };
  }

  function manualHardWarning(checks: VerificationCheck[]): string | null {
    const openFailed = checks.find((c) => c.id === "open" && c.status === "failed" && !c.waived);
    if (openFailed) return "页面无法正常打开";
    const hardFailed = checks.find((c) => (c.kind === "generic" || c.kind === "infra") && c.status === "failed" && !c.waived);
    return hardFailed ? hardFailed.title : null;
  }

  function confirmManualHardWarning(checks: VerificationCheck[]) {
    const warning = manualHardWarning(checks);
    if (!warning) return true;
    return window.confirm(`自动验收显示「${warning}」，仍要人工验证并保存当前候选吗？人工走查确认正常后才会通过。`);
  }

  async function postManualAccept(runId: string, candidateId: string, checks: VerificationCheck[]) {
    const payloadChecks = checks.map((check) => check.status === "running"
      ? { ...check, status: "skipped" as const, detail: check.detail || "人工验证：已停止自动验收" }
      : check);
    try {
      const res = await fetch(`/api/runs/${runId}/manual-accept`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ candidateId, checks: payloadChecks }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false as const, message: data?.error ?? "人工验证保存失败" };
      return { ok: true as const, data };
    } catch {
      return { ok: false as const, message: "人工验证保存失败，请稍后重试" };
    }
  }

  async function completeManualAccept(candidate: CandidatePayload, checks: VerificationCheck[]) {
    const result = await postManualAccept(candidate.runId, candidate.id, checks);
    setManualSavingId(null);
    if (!result.ok) {
      setNotice(result.message);
      return result;
    }
    activeCandidateRef.current = null;
    verificationProgressRef.current = [];
    manualRequestRef.current = null;
    repairWaitRef.current = null;
    setLiveVerification(null);
    postOpenNoticeRef.current = "已保存为人工验证版本，请在右侧预览中手动走查后确认正常";
    return result;
  }

  async function requestManualVerify(checksSnapshot?: VerificationCheck[]) {
    if (manualSavingId || manualRequestRef.current) return;
    const candidate = activeCandidateRef.current;
    if (!candidate) {
      setNotice("当前没有可人工验证的候选");
      return;
    }
    const repair = repairWaitRef.current;
    const checks = Array.isArray(checksSnapshot)
      ? checksSnapshot
      : repair && repair.candidate.id === candidate.id
        ? repair.checks
        : verificationProgressRef.current;
    if (!confirmManualHardWarning(checks)) return;
    setManualSavingId(candidate.id);
    if (repair && repair.candidate.id === candidate.id) {
      const entry = { runId: candidate.runId, candidateId: candidate.id, promise: completeManualAccept(candidate, checks) };
      manualSavedRef.current = entry;
      const result = await entry.promise;
      if (!result.ok && manualSavedRef.current === entry) manualSavedRef.current = null;
      return;
    }
    if (verifyAbort.current) {
      manualRequestRef.current = { candidateId: candidate.id, checks };
      verifyAbort.current.abort();
      return;
    }
    await completeManualAccept(candidate, checks);
  }

  // 修复等待期间发起的人工保存：等同一个结果，成功则终止整个自动修复链，失败则继续处理修复流
  async function settleManualTakeover(candidateId: string): Promise<boolean> {
    const entry = manualSavedRef.current;
    if (!entry || entry.candidateId !== candidateId) return false;
    const result = await entry.promise;
    if (manualSavedRef.current === entry) manualSavedRef.current = null;
    return result.ok;
  }

  function takeManualRequest(candidateId: string): { candidateId: string; checks: VerificationCheck[] } | null {
    const manual = manualRequestRef.current as { candidateId: string; checks: VerificationCheck[] } | null;
    if (!manual || manual.candidateId !== candidateId) return null;
    manualRequestRef.current = null;
    return manual;
  }

  async function persistStoppedReport(candidate: CandidatePayload, checks: VerificationCheck[]) {
    if (!checks.length) return;
    const report: VerificationReport = {
      ok: false,
      verdict: "blocked",
      durationMs: 0,
      flowsCount: candidate.flows.length,
      incomplete: true,
      stopped: true,
      note: "已停止自动验收",
      checks: checks.map((check) => check.status === "running"
        ? { ...check, status: "skipped" as const, detail: "已停止自动验收" }
        : check),
    };
    await fetch(`/api/runs/${candidate.runId}/report`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ candidateId: candidate.id, report }),
    }).catch(() => {});
  }

  // 浏览器里验收候选：通过就保存版本，不通过就带具体失败修复后重验；
  // 只有连续失败或验收器自身故障才结束，当前版本始终不动
  async function resolveCandidate(initial: CandidatePayload): Promise<{ failure: string; reported: boolean }> {
    let candidate = initial;
    let focusFlowIds: string[] = [];
    resumedCandidates.current.add(candidate.id);
    const rejectRun = async (runId: string, message: string, reported: boolean) => {
      await fetch(`/api/runs/${runId}/reject`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message }),
      }).catch(() => {});
      return { failure: message, reported };
    };
    // 修复链结束时定向验证可能只跑过重点流程；补一次完整验收并写回失败候选，
    // 让人工复核/人工关闭基于全部流程结果（若恰好完整通过则直接保存版本）
    const completeFailedReport = async (target: CandidatePayload, incomplete: VerificationReport): Promise<boolean> => {
      if (!incomplete.incomplete || verifyAbort.current?.signal.aborted) return false;
      activeCandidateRef.current = null;
      const controller = new AbortController();
      verifyAbort.current = controller;
      setLiveVerification({ status: "running", progress: incomplete.checks, note: "正在补全完整验收报告…" });
      try {
        let abortReject: ((error: Error) => void) | null = null;
        const aborted = new Promise<never>((_, reject) => { abortReject = reject; });
        const onAbort = () => abortReject?.(new Error("已停止验收"));
        controller.signal.addEventListener("abort", onAbort, { once: true });
        let full: VerificationReport;
        try {
          full = await Promise.race([
            verifyCandidate({
              html: target.html,
              flows: target.flows,
              projectData: appData.current,
              signal: controller.signal,
              onStop: () => {
                verifyAbort.current?.abort();
                void cancelActiveRun(target.runId);
              },
            }),
            aborted,
          ]);
        } finally {
          controller.signal.removeEventListener("abort", onAbort);
        }
        if (controller.signal.aborted) return false;
        setLiveVerification({
          status: full.verdict === "passed" ? "passed" : full.verdict === "partial" ? "partial" : "failed",
          progress: full.checks,
          report: full,
          ...(full.note ? { note: full.note } : {}),
        });
        if (full.ok) {
          const res = await fetch(`/api/runs/${target.runId}/accept`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ candidateId: target.id, report: full }),
          });
          return res.ok || res.status === 409;
        }
        await fetch(`/api/runs/${target.runId}/report`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ candidateId: target.id, report: full }),
        }).catch(() => {});
      } catch {}
      finally {
        if (verifyAbort.current === controller) verifyAbort.current = null;
      }
      return false;
    };

    while (true) {
      if (verifyAbort.current?.signal.aborted) return { failure: "已停止生成", reported: true };
      activeRunIdRef.current = candidate.runId;
      activeCandidateRef.current = candidate;
      verificationProgressRef.current = [];
      manualRequestRef.current = null;
      repairWaitRef.current = null;
      manualSavedRef.current = null;
      setRunId(candidate.runId);
      const controller = new AbortController();
      verifyAbort.current = controller;
      setLiveVerification({ status: "running", progress: [], ...(candidate.note ? { note: candidate.note } : {}) });
      let progressChecks: VerificationCheck[] = [];
      let report: VerificationReport;
      let abortReject: ((error: Error) => void) | null = null;
      const aborted = new Promise<never>((_, reject) => { abortReject = reject; });
      const onAbort = () => abortReject?.(new Error("已停止验收"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
      try {
        report = await Promise.race([
          verifyCandidate({
            html: candidate.html,
            flows: candidate.flows,
            projectData: appData.current,
            focusFlowIds,
            signal: controller.signal,
            onStop: () => { void stop(); },
            onManualVerify: requestManualVerify,
            onProgress: (p) => {
              const check = checkFromProgress(p);
              const index = progressChecks.findIndex((x) => x.id === check.id);
              const progress = index >= 0
                ? progressChecks.map((x, i) => (i === index ? check : x))
                : [...progressChecks, check];
              progressChecks = progress;
              verificationProgressRef.current = progress;
              setLiveVerification((prev) => {
                if (!prev) return { status: "running", progress, ...(candidate.note ? { note: candidate.note } : {}) };
                return { ...prev, progress };
              });
            },
          }),
          aborted,
        ]);
      } catch (e) {
        if (controller.signal.aborted) {
          const manual = takeManualRequest(candidate.id);
          if (manual) {
            const result = await completeManualAccept(candidate, manual.checks);
            return result.ok ? { failure: "", reported: false } : { failure: result.message, reported: false };
          }
          return { failure: "已停止生成", reported: true };
        }
        const message = e instanceof Error ? e.message : "验收器异常";
        return rejectRun(candidate.runId, `自动验收运行失败：${message}`, false);
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        if (verifyAbort.current === controller) verifyAbort.current = null;
      }
      if (controller.signal.aborted) {
        const manual = takeManualRequest(candidate.id);
        if (manual) {
          const result = await completeManualAccept(candidate, manual.checks);
          return result.ok ? { failure: "", reported: false } : { failure: result.message, reported: false };
        }
        return { failure: "已停止生成", reported: true };
      }

      verificationProgressRef.current = report.checks;
      setLiveVerification({
        status: report.verdict === "passed" ? "passed" : report.verdict === "partial" ? "partial" : "failed",
        progress: report.checks,
        report,
        ...(report.note ?? candidate.note ? { note: report.note ?? candidate.note } : {}),
      });

      // 反馈条件模式：目标条件有可量化改善且没有新破坏时保存（即使仍有历史遗留项）；
      // 没有条件/旧流程时保持原来的保存与回归门禁
      const conditionFlows = candidate.flows.filter((flow) => flow.source === "requested");
      const hasCondition = candidate.kind === "modify" && Boolean(candidate.conditionId) && conditionFlows.length > 0;
      // 直接修改模式：有 conditionId 但没有 requested 条件流程（样式/视觉等无法自动核对）
      const isDirect = candidate.kind === "modify" && Boolean(candidate.conditionId) && conditionFlows.length === 0;
      let conditionImproved = false;
      let conditionComplete = false;
      let newBreakage = false;
      if (hasCondition) {
        const progress = conditionProgress(conditionFlows, report);
        conditionImproved = progress.passed > (candidate.baselinePassed ?? 0);
        conditionComplete = progress.complete;
        newBreakage = hasNewBreakage(report, candidate.flows, candidate.baseReport ?? null);
      } else if (isDirect) {
        newBreakage = hasNewBreakage(report, candidate.flows, candidate.baseReport ?? null);
      }
      const regressionFailed = !hasCondition && !isDirect && report.verdict === "partial"
        && (candidate.kind === "modify" || candidate.kind === "fix")
        && hasRegressionFailure(report, candidate.flows);
      const shouldSave = hasCondition
        ? !report.incomplete && !newBreakage && (conditionComplete || conditionImproved)
        : isDirect
          ? !report.incomplete && !newBreakage
          : report.verdict !== "blocked" && !regressionFailed;
      if (shouldSave) {
        const res = await fetch(`/api/runs/${candidate.runId}/accept`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ candidateId: candidate.id, report }),
        });
        if (res.ok || res.status === 409) return { failure: "", reported: false };
        const data = await res.json().catch(() => null);
        return rejectRun(candidate.runId, data?.error ?? "保存版本失败", false);
      }

      // 验收器自身没跑起来（例如缺少流程）不能靠“修应用”解决，直接结束本次任务
      const infraOnly = report.checks.some((c) => c.kind === "infra" && c.status === "failed")
        && report.checks.every((c) => c.kind === "infra" || c.status !== "failed");
      if (infraOnly) {
        const detail = report.checks.find((c) => c.kind === "infra" && c.status === "failed")?.detail;
        return rejectRun(candidate.runId, `自动验收未能完成${detail ? `：${detail}` : ""}`, false);
      }

      setLiveVerification({
        status: "running",
        progress: report.checks,
        note: `正在根据未通过的 ${report.checks.filter((c) => c.status === "failed").length} 项检查修复…`,
      });
      repairWaitRef.current = { runId: candidate.runId, candidate, checks: report.checks };
      const res = await fetch(`/api/runs/${candidate.runId}/repair`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ candidateId: candidate.id, report }),
      });
      if (await settleManualTakeover(candidate.id)) {
        repairWaitRef.current = null;
        return { failure: "", reported: false };
      }
      if (!res.ok) {
        repairWaitRef.current = null;
        const data = await res.json().catch(() => null);
        if (res.status === 422 && report.incomplete) {
          const recovered = await completeFailedReport(candidate, report);
          if (recovered) return { failure: "", reported: false };
        }
        return { failure: data?.error ?? "自动修复失败", reported: res.status === 422 };
      }
      const failedChecks = report.checks.filter((c) => c.status === "failed" && !c.waived);
      focusFlowIds = failedChecks.length > 0 && failedChecks.every((c) => c.kind === "flow" && c.flowId)
        ? Array.from(new Set(failedChecks.map((c) => c.flowId as string)))
        : [];
      const next = await readRunStream(res, { appendSteps: false });
      if (await settleManualTakeover(candidate.id)) {
        repairWaitRef.current = null;
        return { failure: "", reported: false };
      }
      repairWaitRef.current = null;
      if (next.failure) {
        if (report.incomplete) {
          const recovered = await completeFailedReport(candidate, report);
          if (recovered) return { failure: "", reported: false };
        }
        return { failure: next.failure, reported: true };
      }
      if (!next.candidate) return rejectRun(candidate.runId, "修复没有产出新的候选版本", false);
      candidate = next.candidate;
      activeCandidateRef.current = candidate;
      resumedCandidates.current.add(candidate.id);
    }
  }

  async function run(id: string, body?: object, onEvent?: OnEvent, opts?: { userText?: string | null }) {
    setBusy(true);
    setChars(0);
    setNotice("");
    setAppError("");
    setRunId("");
    activeRunIdRef.current = "";
    cancelPromiseRef.current = null;
    setLiveUserText(opts?.userText ?? null);
    setLiveVerification(null);
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    activeCandidateRef.current = null;
    verificationProgressRef.current = [];
    manualRequestRef.current = null;
    repairWaitRef.current = null;
    manualSavedRef.current = null;
    setManualSavingId(null);
    const kind: RunKind = body && typeof (body as { kind?: unknown }).kind === "string"
      ? ((body as { kind: RunKind }).kind)
      : "generate";
    setActiveKind(kind);
    // generate 带计划时，执行过程按计划步骤展示进度；其余场景沿用过程文本
    const plan = body && Array.isArray((body as { plan?: unknown }).plan)
      ? ((body as { plan: PlanStep[] }).plan.filter((s) => s && s.title).map((s) => ({ ...s, status: "pending" as const })))
      : [];
    const hasPlanSteps = kind === "generate" && plan.length > 0;
    setSteps(hasPlanSteps ? plan : []);
    let failure = "";
    let reported = false;
    try {
      const res = await fetch(`/api/projects/${id}/runs`, {
        method: "POST",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const state = await readRunStream(res, { appendSteps: !hasPlanSteps, onEvent });
      failure = state.failure;
      reported = state.streamReported;
      if (!failure && state.candidate) {
        const outcome = await resolveCandidate(state.candidate);
        activeCandidateRef.current = null;
        failure = outcome.failure;
        reported = outcome.reported;
      }
    } catch (e) {
      failure = e instanceof Error ? e.message : "请求失败";
    }
    // 人工终止后先等取消接口落库再刷新，避免读到旧的 running 任务状态让卡片一直转圈
    const pendingCancel = cancelPromiseRef.current as Promise<unknown> | null;
    if (pendingCancel) {
      await pendingCancel.catch(() => {});
      cancelPromiseRef.current = null;
    }
    await open(id);
    if (postOpenNoticeRef.current) {
      setNotice(postOpenNoticeRef.current);
      postOpenNoticeRef.current = "";
    }
    if (failure === "已停止生成") failure = "已停止生成，当前版本保持不变";
    if (failure && !reported) setNotice(failure);
    setBusy(false);
    refresh();
    return failure;
  }

  // 刷新页面后如果还有候选等待验收，自动接着验，不丢已经生成的内容
  const pendingId = detail?.pendingCandidate?.id;
  useEffect(() => {
    const pending = detail?.pendingCandidate;
    if (!pending || busy || !detail || resumedCandidates.current.has(pending.id)) return;
    const project = detail.project.id;
    resumedCandidates.current.add(pending.id);
    const candidate: CandidatePayload = {
      id: pending.id,
      runId: pending.run_id,
      kind: pending.kind,
      html: pending.html,
      flows: pending.flows,
      instruction: pending.instruction,
      attempt: pending.attempt,
      maxAttempts: 2,
      ...(pending.conditionId ? {
        conditionId: pending.conditionId,
        baselinePassed: pending.baselinePassed ?? 0,
        baselineTotal: pending.baselineTotal ?? 0,
        baseReport: pending.baseReport ?? null,
      } : {}),
    };
    const runRecord = detail.runs.find((r) => r.id === pending.run_id);
    setBusy(true);
    setNotice("");
    setAppError("");
    repairWaitRef.current = null;
    manualSavedRef.current = null;
    manualRequestRef.current = null;
    setManualSavingId(null);
    setActiveKind(pending.kind);
    setSteps(runRecord?.steps ?? []);
    setRunId(pending.run_id);
    setChars(0);
    setLiveUserText(pending.kind === "generate" ? null : pending.instruction || null);
    void (async () => {
      const outcome = await resolveCandidate(candidate);
      activeCandidateRef.current = null;
      await open(project);
      if (postOpenNoticeRef.current) {
        setNotice(postOpenNoticeRef.current);
        postOpenNoticeRef.current = "";
      }
      if (outcome.failure === "已停止生成") setNotice("已停止生成，当前版本保持不变");
      else if (outcome.failure && !outcome.reported) setNotice(outcome.failure);
      setBusy(false);
      refresh();
    })();
    // 只跟随待验收候选；resolveCandidate/open 不需要作为依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingId, busy]);

  async function planFor(id: string) {
    let stepsFromEvent: PlanStep[] = [];
    const failure = await run(id, { kind: "plan" }, (event, data) => {
      if (event === "plan" && Array.isArray(data.steps)) {
        stepsFromEvent = (data.steps as PlanStep[]).filter((s) => s && s.title);
      }
    });
    if (!failure && stepsFromEvent.length) setPlanDraft(stepsFromEvent);
    return failure;
  }

  // 修改前先判断反馈类型：可自动核对的条件先在当前版本跑基线；样式/视觉等具体但无法自动核对的
  // 反馈直接修改；同一版本已追问/条件已满足仍未改代码时不再拦截，自动降级为直接修改。
  async function runModifyWithCondition(id: string, text: string): Promise<string> {
    setBusy(true);
    setChars(0);
    setNotice("");
    setAppError("");
    setRunId("");
    activeRunIdRef.current = "";
    cancelPromiseRef.current = null;
    setLiveUserText(text);
    setLiveVerification(null);
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    activeCandidateRef.current = null;
    verificationProgressRef.current = [];
    manualRequestRef.current = null;
    repairWaitRef.current = null;
    manualSavedRef.current = null;
    setManualSavingId(null);
    setManualSavingRunId(null);
    setActiveKind("modify");
    setSteps([{ title: "正在判断这条反馈如何修改", status: "running" }]);
    const controller = new AbortController();
    verifyAbort.current = controller;
    try {
      const res = await fetch(`/api/projects/${id}/feedback-conditions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instruction: text }),
      });
      const prep = await res.json().catch(() => null);
      if (controller.signal.aborted) {
        if (prep?.runId) await cancelActiveRun(prep.runId);
        await open(id);
        setBusy(false);
        refresh();
        return "已停止生成";
      }
      if (!res.ok || !prep?.conditionId || !Array.isArray(prep.flows)) {
        const message = prep?.error || "无法确认当前版本的问题，请补充更具体的信息";
        await open(id);
        setNotice(message);
        setBusy(false);
        refresh();
        return message;
      }
      activeRunIdRef.current = prep.runId;
      setRunId(prep.runId);
      // 复用同一个 run：不重复写入用户消息
      const startModify = async () => {
        setLiveVerification(null);
        verifyAbort.current = null;
        return run(id, { kind: "modify", prompt: text, continueRunId: prep.runId, conditionId: prep.conditionId }, undefined, { userText: text });
      };
      if (prep.mode === "direct" || prep.flows.length === 0) {
        return await startModify();
      }
      let flows = prep.flows as AcceptanceFlow[];
      let retried = false;
      for (let round = 0; round < 2; round++) {
        const roundController = new AbortController();
        verifyAbort.current = roundController;
        setLiveVerification({ status: "running", progress: [], note: "正在确认当前版本是否确实存在问题…" });
        let abortReject: ((error: Error) => void) | null = null;
        const aborted = new Promise<never>((_, reject) => { abortReject = reject; });
        const onAbort = () => abortReject?.(new Error("已停止验收"));
        roundController.signal.addEventListener("abort", onAbort, { once: true });
        let baseline: VerificationReport;
        try {
          baseline = await Promise.race([
            verifyCandidate({
              html: prep.checkHtml,
              flows,
              projectData: appData.current,
              focusFlowIds: flows.map((flow) => flow.id),
              conditionOnly: true,
              signal: roundController.signal,
              onStop: () => {
                verifyAbort.current?.abort();
                void cancelActiveRun(prep.runId);
              },
              onProgress: (p) => {
                const check = checkFromProgress(p);
                setLiveVerification((prev) => {
                  if (!prev) return { status: "running", progress: [check], note: "正在确认当前版本是否确实存在问题…" };
                  const index = prev.progress.findIndex((x) => x.id === check.id);
                  const progress = index >= 0 ? prev.progress.map((x, i) => (i === index ? check : x)) : [...prev.progress, check];
                  return { ...prev, progress, note: "正在确认当前版本是否确实存在问题…" };
                });
              },
            }),
            aborted,
          ]);
        } catch (e) {
          roundController.signal.removeEventListener("abort", onAbort);
          if (roundController.signal.aborted) {
            await cancelActiveRun(prep.runId);
            await open(id);
            setBusy(false);
            refresh();
            return "已停止生成";
          }
          // 自动核对自身异常时也不能把修改卡死：转成直接修改继续
          const reason = e instanceof Error ? e.message : "确认当前版本问题失败";
          const fallback = await fetch(`/api/runs/${prep.runId}/condition`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ conditionId: prep.conditionId, fallbackDirect: true, reason }),
          }).then((r) => r.json()).catch(() => null);
          if (fallback?.direct) return await startModify();
          await open(id);
          setNotice(reason);
          setBusy(false);
          refresh();
          return reason;
        } finally {
          roundController.signal.removeEventListener("abort", onAbort);
        }
        if (roundController.signal.aborted) {
          await cancelActiveRun(prep.runId);
          await open(id);
          setBusy(false);
          refresh();
          return "已停止生成";
        }
        setLiveVerification({
          status: baseline.verdict === "blocked" ? "failed" : "partial",
          progress: baseline.checks,
          report: baseline,
          note: "正在确认当前版本是否确实存在问题…",
        });
        let confirm: Response;
        let confirmed: Record<string, unknown> | null;
        try {
          confirm = await fetch(`/api/runs/${prep.runId}/condition`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ conditionId: prep.conditionId, report: baseline, retried }),
          });
          confirmed = await confirm.json().catch(() => null);
        } catch {
          if (roundController.signal.aborted) {
            await cancelActiveRun(prep.runId);
            await open(id);
            setBusy(false);
            refresh();
            return "已停止生成";
          }
          const message = "确认当前版本问题失败";
          await open(id);
          setNotice(message);
          setBusy(false);
          refresh();
          return message;
        }
        if (roundController.signal.aborted) {
          await cancelActiveRun(prep.runId);
          await open(id);
          setBusy(false);
          refresh();
          return "已停止生成";
        }
        if (confirm.ok && confirmed?.proceed) {
          const progress = confirmed.progress as { passed: number; total: number } | undefined;
          setSteps([{ title: `当前版本确实存在问题（${progress?.passed ?? 0}/${progress?.total ?? "?"} 项满足），开始修改`, status: "running" }]);
          return await startModify();
        }
        if (confirmed?.direct) {
          return await startModify();
        }
        if (confirmed?.retryBaseline && Array.isArray(confirmed.flows) && confirmed.flows.length) {
          flows = confirmed.flows as AcceptanceFlow[];
          retried = true;
          continue;
        }
        const message = String(confirmed?.error || confirmed?.message || "当前版本无法确认这条反馈，请补充更具体的信息或人工确认");
        await open(id);
        setNotice(message);
        setBusy(false);
        refresh();
        return message;
      }
      const message = "当前版本无法确认这条反馈，请重试";
      await open(id);
      setNotice(message);
      setBusy(false);
      refresh();
      return message;
    } catch (e) {
      if (controller.signal.aborted) {
        await open(id);
        setBusy(false);
        refresh();
        return "已停止生成";
      }
      const message = e instanceof Error ? e.message : "确认当前版本问题失败";
      await open(id);
      setNotice(message);
      setBusy(false);
      refresh();
      return message;
    }
  }

  async function submitComposer(raw: string) {
    const text = raw.trim();
    if (!text || busy) return;
    if (!detail) {
      setBusy(true);
      setNotice("");
      const res = await fetch("/api/projects", { method: "POST", body: JSON.stringify({ prompt: text }) });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice(data?.error ?? "创建失败");
        setBusy(false);
        return;
      }
      setComposer("");
      await open(data.id);
      await planFor(data.id);
      return;
    }
    if (detail.versions.length === 0) return;
    setComposer("");
    const failure = await runModifyWithCondition(detail.project.id, appError ? `${text}\n（当前运行报错：${appError}）`.slice(0, 2000) : text);
    if (failure) setComposer(text);
  }

  async function confirmPlan(steps: PlanStep[]) {
    if (!detail) return;
    const clean = steps
      .map((s) => ({ title: s.title.trim(), criteria: s.criteria?.trim() || undefined }))
      .filter((s) => s.title)
      .slice(0, 8);
    if (!clean.length) return;
    const draft = planDraft ?? clean;
    const failure = await run(detail.project.id, { kind: "generate", plan: clean });
    if (failure) setPlanDraft(draft);
  }

  async function openSeed(slug: string) {
    setBusy(true);
    setNotice("");
    const res = await fetch(`/api/seeds/${slug}`, { method: "POST" });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      setNotice(data?.error ?? "打开失败");
      setBusy(false);
      return;
    }
    await open(data.id);
    setBusy(false);
    setMobileTab("preview");
    refresh();
  }

  // 手动验证：已保存版本直接切到预览；尚未保存的候选打开可交互沙箱弹层
  async function manualVerify(context: { runId?: string; versionId?: string }) {
    if (context.versionId) {
      setViewVersionId(context.versionId);
      setShowCode(false);
      setMobileTab("preview");
      return;
    }
    if (!context.runId) return;
    try {
      const res = await fetch(`/api/runs/${context.runId}/candidate`);
      const data = await res.json().catch(() => null);
      if (!res.ok || typeof data?.html !== "string") {
        setNotice(data?.error ?? "没有可手动验证的候选内容");
        return;
      }
      setManualCandidate({ runId: context.runId, html: data.html });
    } catch {
      setNotice("读取候选失败，请稍后重试");
    }
  }

  // 自动修复失败/被停止或刷新后的人工验证兜底：直接保存该轮最新候选为“人工验证中”版本
  async function manualSaveFailedRun(targetRun: Run) {
    if (!detail) return;
    if (busy) {
      setNotice("当前任务进行中，请结束后再人工验证保存");
      return;
    }
    if (manualSavingRunId) return;
    const info = targetRun.latestCandidate;
    if (!info || info.status === "passed") {
      setNotice("这次任务没有可人工验证的候选");
      return;
    }
    setManualSavingRunId(targetRun.id);
    try {
      const res = await fetch(`/api/runs/${targetRun.id}/candidate`);
      const candidate = await res.json().catch(() => null);
      if (!res.ok || !candidate || typeof candidate.html !== "string" || typeof candidate.id !== "string") {
        setNotice(candidate?.error ?? "没有可人工验证的候选内容");
        return;
      }
      const current = detail.versions.find((v) => v.id === detail.project.current_version_id) ?? detail.versions.at(-1) ?? null;
      const checks = targetRun.verification?.checks ?? [];
      const prompts: string[] = [];
      if (candidate.baseVersionId && current && current.id !== candidate.baseVersionId) {
        prompts.push("当前项目已有更新的版本，保存该候选会基于它创建新版本并设为当前版本。");
      }
      const hard = manualHardWarning(checks);
      if (hard) prompts.push(`自动验收显示「${hard}」。`);
      if (prompts.length && !window.confirm(`${prompts.join("")}仍要人工验证并保存该候选吗？人工走查确认正常后才会通过。`)) {
        return;
      }
      const result = await postManualAccept(targetRun.id, candidate.id, checks);
      if (!result.ok) {
        setNotice(result.message);
        return;
      }
      await open(detail.project.id);
      setNotice("已保存为人工验证版本，请在右侧预览中手动走查后确认正常");
      refresh();
    } catch {
      setNotice("人工验证保存失败，请稍后重试");
    } finally {
      setManualSavingRunId(null);
    }
  }

  // 人工关闭误报项：已保存版本只更新验收报告；尚未保存的候选尝试保存，仍有阻断项则记录关闭进度
  async function waiveCheck(context: { runId?: string; versionId?: string }, check: VerificationCheck) {
    if (!detail) return;
    if ((check.kind === "generic" || check.kind === "infra") && !window.confirm("这是页面打开/运行等硬检查。手动关闭后会把未自动通过的版本设为可用，确定继续吗？")) {
      return;
    }
    setWaivingCheckId(check.id);
    try {
      if (context.versionId) {
        const res = await fetch(`/api/projects/${detail.project.id}/versions/${context.versionId}/waive`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ checkIds: [check.id] }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          setNotice(data?.error ?? "关闭失败");
          return;
        }
        await open(detail.project.id);
        setNotice("已人工关闭该项");
      } else if (context.runId) {
        const res = await fetch(`/api/runs/${context.runId}/accept`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ waiveCheckIds: [check.id] }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          setNotice(data?.error ?? "关闭失败");
          return;
        }
        await open(detail.project.id);
        if (data?.saved) setNotice(`已人工关闭该项并保存版本 ${data.version?.seq ?? ""}`);
        else setNotice("已记录人工关闭，仍有未通过项");
      }
    } catch {
      setNotice("操作失败，请稍后重试");
    } finally {
      setWaivingCheckId(null);
    }
  }

  // 把未通过项整理成第二轮定向修复的输入，用户可以在 Composer 里补充后再发送
  function fixIssues(report?: VerificationReport | null) {
    const versions = detail?.versions ?? [];
    if (!versions.length) {
      setNotice("请先生成可用版本，再针对未通过项修改");
      return;
    }
    const currentVersion = versions.find((v) => v.id === detail?.project.current_version_id) ?? versions.at(-1);
    const target = report ?? currentVersion?.verification ?? null;
    const failed = target?.checks.filter((c) => c.status === "failed") ?? [];
    if (!failed.length) return;
    const lines = failed.slice(0, 6).map((c, i) => `${i + 1}. ${c.title}${c.detail ? `：${c.detail.slice(0, 700)}` : ""}`);
    const text = `请修复以下验收未通过项，保持其他功能、界面和数据不变：\n${lines.join("\n")}`.slice(0, 2000);
    setComposer(text);
    setMobileTab("chat");
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  async function discardDraft() {
    if (!detail || busy) return;
    setBusy(true);
    setNotice("");
    const res = await fetch(`/api/projects/${detail.project.id}/draft/discard`, { method: "POST" }).catch(() => null);
    await open(detail.project.id);
    setBusy(false);
    refresh();
    if (!res || !res.ok) setNotice("放弃草稿失败，请稍后重试");
  }

  async function fixError() {
    if (!detail || !appError) return;
    const error = appError;
    setAppError("");
    const failure = await run(detail.project.id, { kind: "fix", error }, undefined, { userText: `修复运行报错：${error}` });
    if (failure) setAppError(error);
  }

  async function stop() {
    const candidate = activeCandidateRef.current;
    const checks = verificationProgressRef.current;
    verifyAbort.current?.abort();
    await cancelActiveRun();
    if (candidate && checks.length) await persistStoppedReport(candidate, checks);
    activeCandidateRef.current = null;
    verificationProgressRef.current = [];
    manualRequestRef.current = null;
    repairWaitRef.current = null;
    manualSavedRef.current = null;
    setManualSavingId(null);
  }

  async function confirmManualVersion() {
    if (!detail || confirmingManual) return;
    const viewVersions = detail.versions ?? [];
    const targetVersion = viewVersions.find((v) => v.id === detail.project.current_version_id) ?? viewVersions.at(-1);
    if (!targetVersion) return;
    setConfirmingManual(true);
    let message = "确认人工验证失败";
    try {
      const res = await fetch(`/api/projects/${detail.project.id}/versions/${targetVersion.id}/manual-confirm`, { method: "POST" });
      if (res.ok) message = "已确认人工验证通过";
      else {
        const data = await res.json().catch(() => null);
        message = data?.error ?? message;
      }
    } catch {}
    await open(detail.project.id);
    setNotice(message);
    setConfirmingManual(false);
  }

  async function doRollback(version: Version) {
    if (!detail || busy) return;
    setRollbackTarget(null);
    setBusy(true);
    setNotice("");
    setSteps([]);
    setActiveKind(null);
    setLiveUserText(null);
    let failure = "";
    const res = await fetch(`/api/projects/${detail.project.id}/rollback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ versionId: version.id }),
    });
    if (!res.ok) failure = (await res.json().catch(() => null))?.error ?? "回滚失败";
    await open(detail.project.id);
    if (failure) setNotice(failure);
    setBusy(false);
    setMobileTab("preview");
    refresh();
  }

  async function publishVersion() {
    if (!detail || publishing || busy) return;
    setPublishing(true);
    try {
      const res = await fetch(`/api/projects/${detail.project.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice(data?.error ?? "发布失败");
      } else {
        await open(detail.project.id);
        setNotice(`已发布版本 ${data.version_seq}，可以复制链接分享`);
      }
    } catch {
      setNotice("发布失败，请稍后再试");
    }
    setPublishing(false);
    refresh();
  }

  async function unpublishVersion() {
    if (!detail || publishing || busy) return;
    setPublishing(true);
    try {
      const res = await fetch(`/api/projects/${detail.project.id}/publish`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setNotice(data?.error ?? "取消发布失败");
      } else {
        await open(detail.project.id);
        setNotice("已取消发布，原链接已失效");
      }
    } catch {
      setNotice("取消发布失败，请稍后再试");
    }
    setPublishing(false);
    refresh();
  }

  async function retryRun(runToRetry: Run, userText?: string) {
    if (!detail || busy) return;
    if (runToRetry.kind === "plan") {
      await planFor(detail.project.id);
      return;
    }
    if (runToRetry.kind === "generate") {
      const plans = detail.runs.filter((r) => r.kind === "plan" && r.status === "succeeded");
      await run(detail.project.id, { kind: "generate", plan: plans.at(-1)?.steps });
      return;
    }
    if (runToRetry.kind === "modify") {
      const prompt = (userText ?? "").trim();
      if (!prompt) return;
      await runModifyWithCondition(detail.project.id, prompt);
      return;
    }
    if (runToRetry.kind === "fix") {
      const error = (userText ?? "").replace(/^修复运行报错：/, "").trim();
      if (!error) return;
      await run(detail.project.id, { kind: "fix", error }, undefined, { userText });
    }
  }

  const versions = detail?.versions ?? [];
  const current = versions.find((v) => v.id === detail?.project.current_version_id) ?? versions.at(-1);
  const shown = versions.find((v) => v.id === viewVersionId) ?? current;
  const turns = useMemo(() => (detail ? buildTurns(detail) : []), [detail]);

  const waitingForPlan = planDraft !== null;
  const composerMode: "create" | "modify" | "waiting" = !detail
    ? "create"
    : versions.length > 0 && !waitingForPlan
      ? "modify"
      : "waiting";
  const live: LiveRun | null = busy && activeKind
    ? { kind: activeKind, steps, chars, userText: liveUserText, verification: liveVerification }
    : null;
  const canStartManualVerify = Boolean(
    busy
    && liveVerification?.status === "running"
    && activeCandidateRef.current
    && !manualSavingId,
  );
  const startManualVerify = canStartManualVerify
    ? () => { void requestManualVerify(liveVerification?.progress ?? []); }
    : undefined;

  return (
    <main className="flex h-dvh w-full overflow-hidden bg-canvas text-ink">
      <aside
        className={cn(
          "hidden shrink-0 overflow-hidden border-r border-line transition-[width] duration-200 lg:block",
          sidebarCollapsed ? "lg:w-14" : "lg:w-64",
        )}
      >
        <Sidebar
          projects={projects}
          activeId={detail?.project.id ?? null}
          busy={busy}
          collapsed={sidebarCollapsed}
          onToggle={toggleSidebarCollapsed}
          onNew={() => { open(""); setMobileTab("chat"); }}
          onOpen={(id) => { open(id); setMobileTab("chat"); }}
        />
      </aside>

      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="关闭侧栏遮罩"
            className="absolute inset-0 bg-slate-900/30"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl">
            <Sidebar
              projects={projects}
              activeId={detail?.project.id ?? null}
              busy={busy}
              onNew={() => { setSidebarOpen(false); open(""); setMobileTab("chat"); }}
              onOpen={(id) => { setSidebarOpen(false); open(id); setMobileTab("chat"); }}
              onClose={() => setSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 lg:hidden">
          <button
            type="button"
            aria-label="打开项目列表"
            onClick={() => setSidebarOpen(true)}
            className="grid size-8 place-items-center rounded-lg text-muted transition hover:bg-subtle"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 6h18M3 12h18M3 18h18" />
            </svg>
          </button>
          <div className="min-w-0 flex-1 truncate text-sm font-semibold">
            {detail?.project.title ?? "Atoms Demo"}
          </div>
          <div role="tablist" aria-label="工作区视图" className="flex rounded-lg bg-subtle p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "chat"}
              onClick={() => setMobileTab("chat")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                mobileTab === "chat" ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted",
              )}
            >
              对话
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobileTab === "preview"}
              onClick={() => setMobileTab("preview")}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs font-medium transition",
                mobileTab === "preview" ? "bg-white text-ink shadow-[0_1px_2px_rgba(15,23,42,0.08)]" : "text-muted",
              )}
            >
              预览
            </button>
          </div>
        </header>

        <div className="flex min-h-0 min-w-0 flex-1">
          <section
            className={cn(
              "min-h-0 min-w-0 flex-col border-r border-line bg-panel lg:flex lg:shrink-0 lg:flex-none",
              sidebarCollapsed
                ? "lg:w-[clamp(420px,38vw,560px)] xl:w-[clamp(480px,38vw,620px)]"
                : "lg:w-[400px] xl:w-[460px]",
              mobileTab === "chat" ? "flex flex-1" : "hidden",
            )}
          >
            <div className="hidden h-12 shrink-0 items-center gap-2 border-b border-line px-4 lg:flex">
              {detail ? (
                <>
                  <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">{detail.project.title}</h1>
                  <span className="shrink-0 text-[11px] text-faint">{versions.length} 个版本</span>
                </>
              ) : (
                <h1 className="text-sm font-semibold">新建应用</h1>
              )}
            </div>

            <div className="flex min-h-0 flex-1 flex-col">
              {detail ? (
                <Thread
                  turns={turns}
                  detail={detail}
                  planDraft={planDraft}
                  busy={busy}
                  activeKind={activeKind}
                  live={live}
                  currentVersionId={current?.id}
                  publishedVersionId={detail.publication?.version_id ?? null}
                  onPlanChange={setPlanDraft}
                  onConfirmPlan={confirmPlan}
                  onReplan={() => planFor(detail.project.id)}
                  onViewVersion={(id) => { setViewVersionId(id); setShowCode(false); setMobileTab("preview"); }}
                  onRequestRollback={setRollbackTarget}
                  onRetryRun={retryRun}
                  onGenerateDirect={() => run(detail.project.id)}
                  onFixIssues={versions.length > 0 ? fixIssues : undefined}
                  onWaiveCheck={waiveCheck}
                  onManualVerify={manualVerify}
                  onStartManualVerify={startManualVerify}
                  onManualSaveRun={manualSaveFailedRun}
                  manualSavingRunId={manualSavingRunId}
                  waivingCheckId={waivingCheckId}
                  onStop={busy ? stop : undefined}
                />
              ) : (
                <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                  <HomeWelcome
                    seeds={seeds}
                    busy={busy}
                    onOpenSeed={openSeed}
                    onPickExample={(text) => setComposer(text)}
                  />
                </div>
              )}

              {detail?.workingDraft && !busy && (
                <div
                  data-working-draft="1"
                  className="mx-3 mb-2 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 sm:mx-4"
                >
                  <span className="flex-1 leading-relaxed">
                    有一份尚未完成验证的修改草稿（{detail.workingDraft.instruction.slice(0, 36) || "上次修改"}），本次修改会基于这份草稿继续。
                  </span>
                  <button
                    type="button"
                    onClick={discardDraft}
                    className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-900 transition hover:bg-amber-100"
                  >
                    放弃草稿
                  </button>
                </div>
              )}

              {notice && (() => {
                const success = notice.startsWith("已发布") || notice.startsWith("已取消发布");
                return (
                  <div
                    role={success ? "status" : "alert"}
                    className={cn(
                      "mx-3 mb-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs sm:mx-4",
                      success ? "border-brand/20 bg-brand-soft text-brand" : "border-danger/15 bg-danger-soft text-danger",
                    )}
                  >
                    {success ? (
                      <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="flex-1 leading-relaxed">{notice}</span>
                    <button type="button" aria-label="关闭提示" onClick={() => setNotice("")} className="rounded p-0.5 hover:bg-black/5">
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                );
              })()}

              <Composer
                value={composer}
                onChange={setComposer}
                onSubmit={submitComposer}
                busy={busy}
                onStop={stop}
                loadingLabel={liveVerification ? "终止验收" : "停止生成"}
                mode={composerMode}
                placeholder={
                  busy
                    ? composerMode === "modify"
                      ? "正在修改应用…"
                      : "正在生成应用…"
                    : composerMode === "create"
                      ? "描述你想做的应用，例如：一个记账本…"
                      : composerMode === "modify"
                        ? "描述要修改的地方，例如：把按钮改成「记一笔」…"
                        : waitingForPlan
                          ? "请先确认上方实现计划"
                          : "当前项目还没有生成应用"
                }
                hint={
                  busy
                    ? "正在处理中，可随时停止"
                    : composerMode === "create"
                      ? "Enter 发送 · Shift+Enter 换行"
                      : composerMode === "modify"
                        ? "会基于当前版本生成新版本，应用数据保留"
                        : waitingForPlan
                          ? "确认计划后会开始生成"
                          : "可以在对话中重试或重新规划"
                }
                suggestions={composerMode === "modify" ? ["优化手机端样式", "增加筛选功能", "改进空状态提示"] : []}
                activeVersionSeq={composerMode === "modify" ? current?.seq ?? null : null}
              />
            </div>
          </section>

          <section
            className={cn(
              "min-h-0 min-w-0 flex-1 flex-col bg-canvas lg:flex",
              mobileTab === "preview" ? "flex" : "hidden",
            )}
          >
            <PreviewPane
              detail={detail}
              busy={busy}
              activeKind={activeKind}
              shown={shown}
              current={current}
              versions={versions}
              showCode={showCode}
              onToggleCode={() => setShowCode((v) => !v)}
              onSelectVersion={(id) => setViewVersionId(id)}
              onShowCurrent={() => setViewVersionId(null)}
              onRequestRollback={setRollbackTarget}
              appError={appError}
              onFixError={fixError}
              verifying={liveVerification}
              onFixIssues={versions.length > 0 ? fixIssues : undefined}
              onWaiveCheck={current ? (check) => waiveCheck({ versionId: current.id }, check) : undefined}
              waivingCheckId={waivingCheckId}
              onStopVerification={busy ? stop : undefined}
              onStartManualVerify={startManualVerify}
              onConfirmManual={confirmManualVersion}
              confirmingManual={confirmingManual}
              publication={detail?.publication ?? null}
              publishing={publishing}
              onPublish={publishVersion}
              onUnpublish={unpublishVersion}
              onRefreshPreview={() => setPreviewNonce((n) => n + 1)}
              previewKey={shown ? `${shown.id}-${previewNonce}` : "empty"}
              iframeRef={iframeRef}
            />
          </section>
        </div>
      </div>

      {manualCandidate && (
        <CandidatePreviewDialog
          runId={manualCandidate.runId}
          html={manualCandidate.html}
          onClose={() => setManualCandidate(null)}
        />
      )}

      {rollbackTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setRollbackTarget(null); }}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rollback-title"
            className="w-full max-w-sm rounded-2xl border border-line bg-panel p-5 shadow-2xl"
          >
            <h2 id="rollback-title" className="text-base font-semibold text-ink">回滚到版本 {rollbackTarget.seq}？</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              会把版本 {rollbackTarget.seq} 的内容复制成一个新版本并设为当前版本。旧版本都会保留，已保存的应用数据不会丢失。
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => setRollbackTarget(null)}
                className="rounded-lg border border-line bg-white px-3.5 py-2 text-sm text-ink transition hover:bg-subtle disabled:opacity-40"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => doRollback(rollbackTarget)}
                className="rounded-lg bg-brand px-3.5 py-2 text-sm font-medium text-white transition hover:bg-brand-strong disabled:opacity-40"
              >
                {busy ? "回滚中…" : "确认回滚"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
