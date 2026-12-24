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

// 修改前先编译本次反馈的可核对条件；客户端随后在当前版本上跑一遍基线。
// 编译失败/无法核对会直接结束任务并留下具体问题，不进入代码生成。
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
    });
    if (controller.signal.aborted) {
      failRun(runId, "已停止生成");
      return Response.json({ error: "已停止生成", runId }, { status: 409 });
    }
    if (!result.ok) {
      const question = "question" in result ? result.question : "无法把这条反馈转成可自动核对的条件";
      const message = "question" in result
        ? `需要你补充一个具体信息：${question}`
        : `无法把这条反馈转成可核对的条件（${result.error}），请补充具体现象或期望，或人工确认。`;
      failRun(runId, message);
      return Response.json({ error: message, runId, ...(("question" in result) ? { needsClarification: true } : {}) }, { status: 422 });
    }
    // 条件流程 id 加本轮前缀，避免与旧流程 id 冲突，便于冻结与进度统计
    const short = runId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8);
    const flows = result.flows.map((flow, index) => ({
      ...flow,
      id: `fb-${short}-${index + 1}`,
      source: "requested" as const,
    }));
    const draft = getWorkingDraft(id, current.id);
    const condition = saveFeedbackCondition({
      runId,
      projectId: id,
      baseVersionId: current.id,
      baseCandidateId: draft?.id ?? null,
      instruction,
      flows,
    });
    return Response.json({
      runId,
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
