import { streamChat, type ChatMessage } from "../llm";
import { recordUsage, reserveCall } from "../limit";

const SYSTEM = `你是产品经理。根据用户需求给出 3 到 5 条简短的实现步骤。
只输出步骤，每行一条，不要编号、不要解释、不要空行。每条不超过 30 个字。`;

type Emit = (event: string, data: object) => void;

export async function plan(input: { prompt: string; ownerId: string; ip: string; runId: string; signal?: AbortSignal }, emit: Emit) {
  if (input.signal?.aborted) throw new Error("已停止生成");
  const usageId = reserveCall(input.ownerId, input.ip, input.runId);
  emit("step", { text: "正在规划实现步骤" });
  const started = Date.now();
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM }, { role: "user", content: input.prompt }];
  const out = await streamChat(messages, () => {}, input.signal);
  recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started);
  if (input.signal?.aborted) throw new Error("已停止生成");
  const steps = out.text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (steps.length < 2) throw new Error("规划失败，请重试");
  return steps;
}
