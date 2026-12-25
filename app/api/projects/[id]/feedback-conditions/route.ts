import { headers } from "next/headers";
import { compileFeedbackCondition } from "@/lib/agent/acceptance";
import { getOwnerId } from "@/lib/auth";
import { getProject, MAX_PROMPT } from "@/lib/projects";
import {
  failRun,
  getCurrentVersion,
  getWorkingDraft,
  registerRun,
  saveFeedbackCondition,
  startRun,
  unregisterRun,
} from "@/lib/runs";

// 修改前判断本次反馈走哪条路（自动验证只作为辅助，不再做修改前条件基线门禁）：
// - condition：能转成客观可核对条件，编译结果作为修改后的辅助核对流程；
// - direct：反馈具体但现有条件无法客观核对（样式/视觉/文案等），直接修改；
// - clarify：真正信息不足时才问一次，用户补充后不再重复追问（直接降级 direct）。
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ownerId = await getOwnerId();
  const { id } = await params;
  const data = getProject(ownerId, id);
  if (!data) return Response.json({ error: "项目不存在" }, { status: 404 });
  const body = await request.json().catch(() => null);
  const instruction = typeof body?.instruction === "string" ? body.instruction.trim() : "";
  if (!instruction || instruction.length > MAX_PROMPT) {
    return Response.json({ error: `请输入 1–${MAX_PROMPT} 字的修改要求` }, { status: 400 });
  }
  const current = getCurrentVersion(id);
  if (!current) return Response.json({ error: "请先生成初版再修改" }, { status: 400 });
  const requirement = String(data.messages.find((m) => m.role === "user")?.content ?? "");
  // 同一已保存版本上如果已经追问/满足/无法核对过且没有产生新版本，下一次用户补充后不再停在门禁：
  // 禁止继续追问，条件编不出来或没有区分度时直接降级为直接修改。
  const versions = data.versions as unknown as { id: string; created_at: number }[];
  const versionCreatedAt = versions.find((version) => version.id === current.id)?.created_at ?? 0;
  const runs = data.runs as unknown as { kind: string; status: string; error?: string | null; created_at: number }[];
  const unresolved = runs.filter((run) => run.kind === "modify" && run.status === "failed"
    && run.created_at > versionCreatedAt
    && typeof run.error === "string"
    && /^(需要你补充一个具体信息|当前版本已经满足|当前版本无法完成这项核对)/.test(run.error));
  const allowClarify = unresolved.length === 0;

  const runId = startRun(ownerId, id, "modify", instruction);
  if (!runId) return Response.json({ error: "上一个任务还在生成中，请稍候刷新" }, { status: 409 });
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const controller = registerRun(runId);
  try {
    const result = await compileFeedbackCondition({
      mode: "modify",
      requirement,
      instruction,
      html: current.html,
      ownerId,
      ip,
      runId,
      signal: controller.signal,
      allowClarify,
    });
    if (controller.signal.aborted) {
      failRun(runId, "已停止生成");
      return Response.json({ error: "已停止生成", runId }, { status: 409 });
    }
    if (!result.ok) {
      const clarify = result.mode === "clarify";
      const message = clarify
        ? `需要你补充一个具体信息：${result.question}`
        : `无法把这条反馈转成可核对的条件（${result.mode === "error" ? result.error : "未知错误"}），请补充具体现象或期望，或人工确认。`;
      failRun(runId, message);
      return Response.json({ error: message, runId, ...(clarify ? { needsClarification: true, mode: "clarify" } : {}) }, { status: 422 });
    }
    const draft = getWorkingDraft(id, current.id);
    if (result.mode === "direct") {
      const condition = saveFeedbackCondition({
        runId,
        projectId: id,
        baseVersionId: current.id,
        baseCandidateId: draft?.id ?? null,
        instruction,
        flows: [],
        mode: "direct",
        directSummary: result.summary,
      });
      return Response.json({
        runId,
        mode: "direct",
        conditionId: condition.id,
        flows: [],
        summary: result.summary,
        // 保留当前版本 HTML 供客户端预览/调试，但 direct 模式跳过基线核对
        checkHtml: current.html,
        baseVersionId: current.id,
        baseVersionSeq: current.seq,
      });
    }
    // 条件流程 id 加本轮前缀，避免与旧流程 id 冲突，便于冻结与进度统计
    const short = runId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);
    const flows = result.flows.map((flow, index) => ({
      ...flow,
      id: `fb-${short}-${index + 1}`,
      source: "requested" as const,
    }));
    const condition = saveFeedbackCondition({
      runId,
      projectId: id,
      baseVersionId: current.id,
      baseCandidateId: draft?.id ?? null,
      instruction,
      flows,
      mode: "condition",
    });
    return Response.json({
      runId,
      mode: "condition",
      conditionId: condition.id,
      flows: condition.flows,
      // 基线核对针对用户当前能看到的已保存版本；实际生成如需继续草稿由运行接口读取草稿
      checkHtml: current.html,
      baseVersionId: current.id,
      baseVersionSeq: current.seq,
    });
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = aborted ? "已停止生成" : error instanceof Error ? error.message : "条件编译失败";
    failRun(runId, message);
    return Response.json({ error: message, runId }, { status: aborted ? 409 : 422 });
  } finally {
    unregisterRun(runId);
  }
}
