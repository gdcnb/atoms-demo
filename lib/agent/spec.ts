import { mkdirSync, writeFileSync } from "node:fs";
import { streamChat, type ChatMessage } from "../llm";
import { assertRunBudget, recordUsage, reserveCall } from "../limit";
import type { PlanStep } from "./plan";
import { parseGenerationSpec, type GenerationSpec } from "./specFormat";

export type { GenerationSpec } from "./specFormat";
export { parseGenerationSpec, formatSpecForPrompt, formatSpecBlock } from "./specFormat";

const SYSTEM = `你是产品与前端架构师。根据用户需求和已确认的实现计划，先产出一份紧凑的「页面实现规格」，供后续生成代码与自动化验收共用。

只输出 JSON，不要解释、不要代码块标记，格式：
{"title":"…","views":[{"id":"英文-id","name":"中文名","purpose":"一句话用途"}],"data":[{"key":"数据键","shape":"结构说明","default":[]}],"controls":[{"id":"英文-id","label":"用户看到的准确文案","action":"触发后的行为"}],"states":["loading","empty","error","normal"],"interactions":[{"trigger":"触发动作","feedback":"视觉交互反馈"}],"design":{"direction":"视觉气质","palette":["#RRGGBB"],"font":"system"}}

字段要求：
- title：页面标题（≤20 字）。
- views：1–4 个主要视图/区块，id 用小写英文和连字符。
- data：需要持久化的数据，key 用英文/下划线（如 items_v1），shape 描述结构，default 给默认值；不需要持久化则为 []。
- controls：3–10 个核心可交互控件（输入框/按钮/选择器/主要操作）；只列页面上唯一、静态存在的控件（该 id 只会出现一次，并直接写在 HTML 元素的 id 属性上）；列表/表格每行重复出现的按钮（如每行删除、勾选）不要放进 controls，改在 interactions 描述。id 用小写英文和连字符且全局唯一；label 是界面上的准确中文文案；action 是点击/输入后的行为。
- states：页面需要覆盖的状态（loading/empty/error/normal 中适用的）。
- interactions：3–6 条关键操作的视觉交互反馈（触发 → 界面状态变化、动效或 toast/内联提示），例如「点击添加 → 列表新增一项并清空输入，toast 提示已添加」「点击删除 → 确认弹层确认后移除并提示」。
- design：direction 是与需求气质匹配的视觉方向（避免通用模板感）；palette 给 3–5 个主题色 hex；font 用 system。
- 所有字段都要可实现、可核对；不要写空泛描述。`;


type Emit = (event: string, data: object) => void;

// 生成前的共享规格：默认模型小调用；失败最多重试一次后降级为 null，绝不阻断生成。
export async function buildGenerationSpec(
  input: { prompt: string; plan?: PlanStep[]; ownerId: string; ip: string; runId: string; signal?: AbortSignal },
  emit: Emit,
): Promise<GenerationSpec | null> {
  if (process.env.ATOMS_SPEC === "off") return null;
  if (input.signal?.aborted) throw new Error("已停止生成");
  emit("step", { text: "正在整理页面实现规格与视觉交互方案" });
  const planBlock = input.plan?.length
    ? `\n\n已确认的实现计划与验收标准：\n${input.plan.map((step, i) => `${i + 1}. ${step.title}${step.criteria ? `｜${step.criteria}` : ""}`).join("\n")}`
    : "";
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: `需求：${input.prompt}${planBlock}\n\n只输出 JSON。` },
  ];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (input.signal?.aborted) throw new Error("已停止生成");
    let raw = "";
    try {
      assertRunBudget(input.runId);
      const usageId = reserveCall(input.ownerId, input.ip, input.runId);
      const started = Date.now();
      const out = await streamChat(messages, () => {}, input.signal, { maxTokens: 1400 });
      recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started, out.model, out.tier);
      if (input.signal?.aborted) throw new Error("已停止生成");
      raw = out.text;
      const dir = process.env.BENCH_OUTPUT_DIR;
      if (dir) {
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(`${dir}/spec-${input.runId}-${Date.now()}.txt`, raw);
        } catch {}
      }
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      lastError = error instanceof Error ? error.message : "模型调用失败";
      if (attempt === 0) continue;
      break;
    }
    const parsed = parseGenerationSpec(raw);
    if (parsed) return parsed;
    lastError = "输出不是合法 JSON";
    if (attempt === 0) {
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        { role: "user", content: "输出不合格：请只输出完整 JSON（不要解释、不要代码块标记），修正后重新输出页面实现规格。" },
      );
    }
  }
  emit("step", { text: `页面规格生成失败（${lastError.slice(0, 80)}），按常规方式生成` });
  return null;
}
