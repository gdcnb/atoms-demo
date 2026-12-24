"use client";

import { useEffect, useRef } from "react";
import { Bubble } from "@ant-design/x";
import { Sparkles } from "lucide-react";
import PlanCard from "./PlanCard";
import RunBlock, { VersionCard } from "./RunBlock";
import type { AssistantBlock, Turn } from "./turns";
import type { LiveRun, PlanStep, ProjectDetail, Run, RunKind, Version } from "./types";
import type { VerificationCheck, VerificationReport } from "@/lib/verify/spec";

type Props = {
  turns: Turn[];
  detail: ProjectDetail | null;
  planDraft: PlanStep[] | null;
  busy: boolean;
  activeKind: RunKind | null;
  live: LiveRun | null;
  currentVersionId?: string | null;
  publishedVersionId?: string | null;
  onPlanChange: (steps: PlanStep[]) => void;
  onConfirmPlan: (steps: PlanStep[]) => void;
  onReplan: () => void;
  onViewVersion: (id: string) => void;
  onRequestRollback: (version: Version) => void;
  onRetryRun: (run: Run, userText?: string) => void;
  onGenerateDirect: () => void;
  onFixIssues?: (report?: VerificationReport | null) => void;
  onWaiveCheck?: (context: { runId?: string; versionId?: string }, check: VerificationCheck) => void;
  onManualVerify?: (context: { runId?: string; versionId?: string }) => void;
  onStartManualVerify?: () => void;
  onManualSaveRun?: (run: Run) => void;
  manualSavingRunId?: string | null;
  waivingCheckId?: string | null;
  onStop?: () => void;
};

const AI_AVATAR = (
  <div className="grid size-7 shrink-0 place-items-center rounded-full bg-ink text-white" aria-hidden="true">
    <Sparkles size={14} />
  </div>
);

export default function Thread({
  turns,
  detail,
  planDraft,
  busy,
  activeKind,
  live,
  currentVersionId,
  publishedVersionId,
  onPlanChange,
  onConfirmPlan,
  onReplan,
  onViewVersion,
  onRequestRollback,
  onRetryRun,
  onGenerateDirect,
  onFixIssues,
  onWaiveCheck,
  onManualVerify,
  onStartManualVerify,
  onManualSaveRun,
  manualSavingRunId,
  waivingCheckId,
  onStop,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const prevTurnCount = useRef(0);
  const lastScrollTop = useRef(0);
  const autoScrollRaf = useRef<number | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const active = document.activeElement;
    if (active && el.contains(active) && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;
    const grew = turns.length > prevTurnCount.current;
    prevTurnCount.current = turns.length;
    if (grew || stickRef.current) {
      if (autoScrollRaf.current !== null) cancelAnimationFrame(autoScrollRaf.current);
      autoScrollRaf.current = requestAnimationFrame(() => {
        autoScrollRaf.current = null;
        // 用户可能在等待这一帧时已经开始上滚（Safari 的 scroll 事件可能晚到），这里再确认一次
        if (grew || stickRef.current) el.scrollTop = el.scrollHeight;
      });
    }
  }, [turns, live, planDraft]);

  // 用户意图优先：Safari 下仅靠 scroll 事件会晚于增量回流，导致上滚被下一帧拽回底部。
  // 直接在 wheel / touchmove / 拖动滚动条发生时解除跟随，不等 scroll 事件。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let touchY = 0;
    const release = () => {
      stickRef.current = false;
      if (autoScrollRaf.current !== null) {
        cancelAnimationFrame(autoScrollRaf.current);
        autoScrollRaf.current = null;
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) release();
      else if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) stickRef.current = true;
    };
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY ?? touchY;
      // 手指向下滑 = 内容向上滚
      if (y > touchY + 2) release();
      else if (y < touchY - 2 && el.scrollHeight - el.scrollTop - el.clientHeight < 140) stickRef.current = true;
      touchY = y;
    };
    const onPointerDown = (e: PointerEvent) => {
      // 点在滚动容器本身（滚动条）时也让出控制权
      if (e.target === el) release();
    };
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("pointerdown", onPointerDown);
    return () => {
      if (autoScrollRaf.current !== null) cancelAnimationFrame(autoScrollRaf.current);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  // 意图优先的底部吸附：任何向上滚动立即解除跟随（哪怕只滚了一点），
  // 向下滚回底部才恢复；否则生成时轻微上滚会被下一个增量拽回底部
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const up = el.scrollTop < lastScrollTop.current;
    lastScrollTop.current = el.scrollTop;
    if (up) stickRef.current = false;
    else if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) stickRef.current = true;
  };

  const renderBlock = (block: AssistantBlock, turn: Turn) => {
    if (block.type === "plan") {
      const editable = !block.confirmed && planDraft !== null && !busy;
      if (editable) {
        return (
          <PlanCard
            key={`plan-${block.run.id}`}
            steps={planDraft}
            editable
            busy={busy}
            onChange={onPlanChange}
            onConfirm={onConfirmPlan}
            onReplan={onReplan}
          />
        );
      }
      // 生成期间/结束后按每步状态渲染：live 流式状态 → 本次生成的持久化状态 → 计划文本兜底
      const liveSteps = live && activeKind === "generate" && live.steps.length ? live.steps : null;
      const genBlock = [...turn.blocks]
        .reverse()
        .find((b) => b.type === "run" && b.run.kind === "generate" && b.run.steps.length > 0);
      const steps = liveSteps ?? (genBlock && genBlock.type === "run" ? genBlock.run.steps : null) ?? block.steps;
      return (
        <PlanCard
          key={`plan-${block.run.id}`}
          steps={steps}
          confirming={!block.confirmed && busy && activeKind === "generate"}
        />
      );
    }
    if (block.type === "run") {
      return (
        <RunBlock
          key={`run-${block.run.id}`}
          run={block.run}
          version={block.version}
          currentVersionId={currentVersionId}
          publishedVersionId={publishedVersionId}
          onViewVersion={onViewVersion}
          onRequestRollback={onRequestRollback}
          onRetry={() => onRetryRun(block.run, turn.user?.content)}
          retrying={busy}
          onFixIssues={onFixIssues && (block.version?.verification || block.run.verification) ? () => onFixIssues(block.version?.verification ?? block.run.verification) : undefined}
          onWaiveCheck={onWaiveCheck ? (check) => onWaiveCheck({ runId: block.run.id, versionId: block.version?.id }, check) : undefined}
          onManualVerify={onManualVerify ? () => onManualVerify({ runId: block.run.id, versionId: block.version?.id }) : undefined}
          onStartManualVerify={block.run.status === "running" ? onStartManualVerify : undefined}
          onManualSave={onManualSaveRun && block.run.status === "failed" && block.run.latestCandidate && block.run.latestCandidate.status !== "passed"
            ? () => onManualSaveRun(block.run)
            : undefined}
          manualSavingRun={manualSavingRunId === block.run.id}
          waivingCheckId={waivingCheckId}
          onStop={onStop}
        />
      );
    }
    if (block.type === "version") {
      return (
        <div key={`version-${block.version.id}`} className="rounded-2xl border border-line bg-panel p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <VersionCard
            version={block.version}
            currentVersionId={currentVersionId}
            isPublished={block.version.id === publishedVersionId}
            onView={onViewVersion}
            onRequestRollback={onRequestRollback}
            onFixIssues={onFixIssues && block.version.verification ? () => onFixIssues(block.version!.verification) : undefined}
          />
        </div>
      );
    }
    return (
      <div
        key={`message-${block.message.id}`}
        className="rounded-2xl border border-line bg-panel px-3.5 py-2.5 text-sm leading-relaxed text-ink shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      >
        {block.message.content}
      </div>
    );
  };

  const hasUsableRun = Boolean(detail?.runs.some((r) => (r.kind === "plan" || r.kind === "generate") && r.status === "succeeded"));
  const noContent = detail && detail.versions.length === 0 && planDraft === null && !busy && !live && !hasUsableRun;
  const liveRun: Run | null = live
    ? { id: "live", kind: live.kind, status: "running", steps: live.steps, error: null, created_at: 0 }
    : null;

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-5"
      aria-label="对话记录"
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-7 pb-2">
        {turns.map((turn) => (
          <div key={turn.key} className="flex flex-col gap-3">
            {turn.user && (
              <Bubble
                placement="end"
                variant="filled"
                shape="corner"
                className="thread-bubble user-bubble"
                content={turn.user.content}
              />
            )}
            {turn.blocks.length > 0 && (
              <Bubble
                placement="start"
                variant="borderless"
                className="thread-bubble ai-bubble"
                avatar={AI_AVATAR}
                content={
                  <div className="flex min-w-0 flex-col gap-3">
                    {turn.blocks.map((block) => renderBlock(block, turn))}
                  </div>
                }
              />
            )}
          </div>
        ))}

        {live && liveRun && (
          <div className="flex flex-col gap-3">
            {live.userText && (
              <Bubble
                placement="end"
                variant="filled"
                shape="corner"
                className="thread-bubble user-bubble"
                content={live.userText}
              />
            )}
            <Bubble
              placement="start"
              variant="borderless"
              className="thread-bubble ai-bubble"
              avatar={AI_AVATAR}
              content={
                <div className="flex min-w-0 flex-col gap-3">
                  <RunBlock
                    run={liveRun}
                    live={{ chars: live.chars }}
                    verification={live.verification}
                    currentVersionId={currentVersionId}
                    onViewVersion={onViewVersion}
                    onRequestRollback={onRequestRollback}
                    onStartManualVerify={onStartManualVerify}
                  />
                </div>
              }
            />
          </div>
        )}

        {noContent && (
          <div className="flex items-start gap-2.5">
            {AI_AVATAR}
            <div className="flex flex-1 flex-col gap-3 rounded-2xl border border-line bg-panel p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <p className="text-sm text-ink">这个项目还没有生成应用。</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={onReplan}
                  className="rounded-lg border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-subtle"
                >
                  重新规划
                </button>
                <button
                  type="button"
                  onClick={onGenerateDirect}
                  className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-strong"
                >
                  直接生成
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
