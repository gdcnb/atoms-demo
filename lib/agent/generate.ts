import { writeFileSync, mkdirSync } from "node:fs";
import { streamChat, type ChatMessage } from "../llm";
import { recordUsage, reserveCall } from "../limit";
import { attributeProblems, type Problem } from "./attribution";
import { applyPatch, PATCH_SYSTEM, stripStepMarkers } from "./patch";
import type { PlanStep } from "./plan";

const RULES = `1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾，不要解释，不要代码块标记。
2. CSS 和 JS 全部内联，不引用任何外部脚本、样式、字体或图片。
3. 需要保存数据时，只用 await window.appStorage.get(key) 和 await window.appStorage.set(key, value)；禁止使用 localStorage、sessionStorage、IndexedDB。
4. 不用 alert 代替界面反馈；适配手机屏幕；处理空状态。`;

const GENERATE_SYSTEM = `你是网页应用工程师。根据需求和实现步骤生成一个可直接运行的单文件应用。
${RULES}
5. 功能要能真正操作，控制在 600 行以内。
6. 严格按给定步骤的顺序实现；每完成一步，紧接着输出一行注释 <!--STEP:n-->（n 是步骤序号），再继续实现下一步。`;

const MODIFY_SYSTEM = `你是网页应用工程师。根据修改要求更新现有的单文件应用，输出修改后的完整 HTML。
${RULES}
5. 保留原有功能和原有数据键，兼容旧数据格式，修改后用户已保存的数据不能丢。
6. 只改与修改要求相关的内容，功能要能真正操作，控制在 600 行以内。`;

const FIX_SYSTEM = `你是网页应用工程师。根据运行时错误信息定位并修复现有的单文件应用，输出修复后的完整 HTML。
${RULES}
5. 只做修复错误所需的最小修改，保留原有功能、界面和数据键，兼容旧数据格式，不能丢用户数据。
6. 功能要能真正操作，控制在 600 行以内。`;

export function extractHtml(text: string) {
  const start = text.search(/<!doctype html|<html/i);
  const end = text.toLowerCase().lastIndexOf("</html>");
  return start >= 0 && end > start ? text.slice(start, end + 7) : "";
}

export function findProblems(html: string, finishReason: string): Problem[] {
  if (finishReason === "length") return [{ code: "truncated", text: "输出超长被截断，请精简实现" }];
  if (!html) return [{ code: "no-html", text: "没有输出完整的 HTML 文档" }];
  const problems: Problem[] = [];
  if (html.length > 200_000) problems.push({ code: "too-large", text: "文件过大" });
  if (/<(script|link|img|iframe|source|audio|video)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html)
    || /(url\(|@import)\s*["']?(https?:)?\/\//i.test(html)) problems.push({ code: "external-resource", text: "引用了外部资源" });
  if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(html)) problems.push({ code: "browser-storage", text: "使用了浏览器存储，应改用 window.appStorage" });
  return problems;
}

const problemText = (problems: Problem[]) => problems.map((p) => p.text).join("；");

// 流式增量解析 <!--STEP:n--> 进度标记：只认完整注释、只接受递增序号（容忍缺失/重复/乱序）
export function createMarkerParser(onStep: (n: number) => void) {
  let scanned = "";
  let pending = "";
  let last = 0;
  const scan = () => {
    const re = /<!--\s*STEP:\s*(\d+)\s*-->/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(scanned))) {
      const n = Number(m[1]);
      if (n > last) { last = n; onStep(n); }
    }
  };
  return {
    push(chunk: string) {
      pending += chunk;
      const cut = pending.lastIndexOf("<!--");
      if (cut >= 0 && !pending.slice(cut).includes("-->")) {
        scanned += pending.slice(0, cut);
        pending = pending.slice(cut);
      } else {
        scanned += pending;
        pending = "";
      }
      scan();
    },
    finish() {
      scanned += pending;
      pending = "";
      scan();
    },
    last: () => last,
  };
}

type Emit = (event: string, data: object) => void;

type RunInput = {
  ownerId: string; ip: string; runId: string; action: string; signal?: AbortSignal;
};

// 单次模型调用：检查停止、占额度、流式转发、记录用量；BENCH_OUTPUT_DIR 存在时留存本次输出
async function callModel(messages: ChatMessage[], input: RunInput, emit: Emit, onDelta?: (chunk: string) => void) {
  if (input.signal?.aborted) throw new Error("已停止生成");
  const usageId = reserveCall(input.ownerId, input.ip, input.runId);
  const started = Date.now();
  const out = await streamChat(messages, (text) => {
    emit("delta", { length: text.length });
    onDelta?.(text);
  }, input.signal);
  recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started);
  if (input.signal?.aborted) throw new Error("已停止生成");
  const benchDir = process.env.BENCH_OUTPUT_DIR;
  if (benchDir) {
    try {
      mkdirSync(benchDir, { recursive: true });
      const file = `${benchDir}/${input.runId}-${usageId.slice(0, 8)}-${Date.now()}.txt`;
      writeFileSync(file, JSON.stringify({ messages, text: out.text, finishReason: out.finishReason }, null, 2));
    } catch {}
  }
  return out;
}

// 生成阶梯：全量生成（带进度标记）→ 校验失败 → 归属步骤 → 最小补丁重试 → 失败回退定向全量重试 → 仍失败报错
async function produce(
  messages: ChatMessage[],
  input: RunInput & { planSteps?: PlanStep[]; emitMarkers?: boolean },
  emit: Emit,
) {
  emit("step", { text: input.action });
  const parser = input.planSteps?.length && input.emitMarkers
    ? createMarkerParser((n) => emit("step_progress", { index: n - 1 }))
    : null;
  const first = await callModel(messages, input, emit, (chunk) => parser?.push(chunk));
  parser?.finish();
  let html = stripStepMarkers(extractHtml(first.text));
  let problems = findProblems(html, first.finishReason);
  if (!problems.length) return html;
  emit("step", { text: "检查生成结果" });

  const stepIndex = attributeProblems(problems, input.planSteps);
  const stepLabel = stepIndex !== null && input.planSteps?.[stepIndex]
    ? `步骤 ${stepIndex + 1}「${input.planSteps[stepIndex].title}」`
    : "";
  emit("step_failed", { index: stepIndex, problems: problems.map((p) => p.text) });

  // 补丁重试：只改失败步骤相关的最小范围；归属不到具体步骤时跳过
  if (stepIndex !== null) {
    emit("step_retrying", { index: stepIndex });
    emit("step", { text: `正在生成最小修复补丁（${stepLabel}）` });
    const requirement = messages.find((m) => m.role === "user")?.content ?? "";
    const patchRequest: ChatMessage[] = [
      { role: "system", content: PATCH_SYSTEM },
      { role: "user", content: `原始需求：${requirement}\n现有应用 HTML：\n${html}\n\n问题（${stepLabel}）：${problemText(problems)}\n请输出修复补丁。` },
    ];
    const patchOut = await callModel(patchRequest, input, emit);
    const patched = applyPatch(html, patchOut.text);
    if (patched) {
      const remaining = findProblems(patched, patchOut.finishReason);
      if (!remaining.length) {
        emit("step", { text: "补丁修复完成，检查通过" });
        return patched;
      }
      html = patched;
      problems = remaining;
    }
  }

  // 回退：定向全量重试（沿用原始对话，带问题反馈与步骤聚焦）
  emit("step_retrying", { index: stepIndex });
  emit("step", { text: `${stepLabel ? `针对${stepLabel} ` : ""}重新生成完整应用` });
  messages.push(
    { role: "assistant", content: first.text },
    { role: "user", content: `${stepLabel ? `${stepLabel}未通过检查。` : ""}请修正后重新输出完整 HTML：${problemText(problems)}` },
  );
  const out = await callModel(messages, input, emit);
  const finalHtml = stripStepMarkers(extractHtml(out.text));
  const finalProblems = findProblems(finalHtml, out.finishReason);
  if (!finalProblems.length) return finalHtml;
  throw new Error(`${stepLabel ? `${stepLabel} ` : ""}未通过检查：${problemText(finalProblems)}`);
}

export function generate(
  input: { prompt: string; plan?: PlanStep[]; ownerId: string; ip: string; runId: string; signal?: AbortSignal },
  emit: Emit,
) {
  const plan = input.plan?.length
    ? `\n\n请按以下步骤实现：\n${input.plan.map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `（完成标准：${s.criteria}）` : ""}`).join("\n")}`
    : "";
  const messages: ChatMessage[] = [{ role: "system", content: GENERATE_SYSTEM }, { role: "user", content: input.prompt + plan }];
  return produce(messages, { ...input, action: "正在按计划生成代码", planSteps: input.plan, emitMarkers: true }, emit);
}

export function modify(
  input: {
    instruction: string;
    html: string;
    history: { role: string; content: string }[];
    plan?: string;
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
  },
  emit: Emit,
) {
  const history = input.history.slice(-6);
  const conversation = history.length
    ? `\n\n最近的对话：\n${history.map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content}`).join("\n")}`
    : "";
  const content = `当前应用的完整 HTML：\n${input.html}${conversation}${input.plan ? `\n\n当前计划：\n${input.plan}` : ""}\n\n本次修改要求：${input.instruction}`;
  const messages: ChatMessage[] = [{ role: "system", content: MODIFY_SYSTEM }, { role: "user", content }];
  return produce(messages, { ...input, action: "正在修改代码" }, emit);
}

export function fix(
  input: {
    error: string;
    html: string;
    history: { role: string; content: string }[];
    plan?: string;
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
  },
  emit: Emit,
) {
  const history = input.history.slice(-6);
  const conversation = history.length
    ? `\n\n最近的对话：\n${history.map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content}`).join("\n")}`
    : "";
  const content = `当前应用的完整 HTML：\n${input.html}${conversation}${input.plan ? `\n\n当前计划：\n${input.plan}` : ""}\n\n运行时错误：${input.error}\n请定位原因并输出修复后的完整 HTML。`;
  const messages: ChatMessage[] = [{ role: "system", content: FIX_SYSTEM }, { role: "user", content }];
  return produce(messages, { ...input, action: "正在修复报错" }, emit);
}
