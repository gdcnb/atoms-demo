import { streamChat, type ChatMessage } from "../llm";
import { assertRunBudget, recordUsage, reserveCall } from "../limit";

export type PlanStep = { title: string; criteria?: string };

const SYSTEM = `你是产品经理。根据用户需求给出 3 到 5 条简短的实现步骤。
每行一条，格式：步骤标题｜验收标准（验收标准描述这一步完成后的可检查效果，不超过 20 个字）。
只输出步骤，不要编号、不要解释、不要空行。`;

type Emit = (event: string, data: object) => void;

// 兼容旧格式：没有｜时整行是标题
function parseStep(line: string): PlanStep {
  const sep = line.indexOf("｜");
  if (sep < 0) return { title: line.slice(0, 60) };
  const title = line.slice(0, sep).trim().slice(0, 60);
  const criteria = line.slice(sep + 1).trim().slice(0, 100);
  return title ? { title, criteria: criteria || undefined } : { title: line.slice(0, 60) };
}

export async function plan(input: { prompt: string; ownerId: string; ip: string; runId: string; signal?: AbortSignal }, emit: Emit) {
  if (input.signal?.aborted) throw new Error("已停止生成");
  assertRunBudget(input.runId);
  const usageId = reserveCall(input.ownerId, input.ip, input.runId);
  emit("step", { text: "正在规划实现步骤" });
  const started = Date.now();
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM }, { role: "user", content: input.prompt }];
  const out = await streamChat(messages, () => {}, input.signal);
  recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started, out.model, out.tier);
  if (input.signal?.aborted) throw new Error("已停止生成");
  const steps = out.text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 5)
    .map(parseStep)
    .filter((s) => s.title);
  if (steps.length < 2) throw new Error("规划失败，请重试");
  return steps;
}
