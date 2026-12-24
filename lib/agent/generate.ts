import { writeFileSync, mkdirSync } from "node:fs";
import { streamChat, type ChatMessage } from "../llm";
import { recordUsage, reserveCall } from "../limit";
import { attributeProblems, type Problem } from "./attribution";
import { applyPatch, PATCH_SYSTEM, stripStepMarkers } from "./patch";
import { findProblems } from "./validate";
import type { PlanStep } from "./plan";

const RULES = `1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾，不要解释，不要代码块标记。
2. CSS 和 JS 全部内联，不引用任何外部脚本、样式、字体或图片。
3. 需要保存数据时，只用 await window.appStorage.get(key) 和 await window.appStorage.set(key, value)；禁止使用 localStorage、sessionStorage、IndexedDB。
4. 不用 alert 代替界面反馈；适配手机屏幕；处理空状态。
5. 单文件应用没有多页面：<a> 的 href 禁止指向站内路径（如 /about.html、./x），页面切换用视图切换或页内锚点（#id），占位交互用按钮；确实需要外链时用 href="https://…" target="_blank" rel="noopener noreferrer"。
布局与图形要求：
- 轮盘、扇区、圆形/多边形裁剪、动画图形必须保证内容真正可见：clip-path 的扇区角度要与旋转步进匹配（例如 8 等分用 45° 楔形），文字不能被父容器或相邻元素遮挡、裁切；不要只靠堆叠多个全尺寸元素再裁剪。
稳定性要求：
- 先同步渲染出完整界面，再异步读取数据。读取放在 async 函数里并用 try/catch，禁止在脚本顶层直接 await。
- 异步加载数据时给出可观察的加载态（如容器 aria-busy="true" 或页面上的「加载中…」文案），加载完成或失败后及时切换为内容并清除加载态，不要永久停留在加载中。
- 读到 null 或格式不符时用默认值，例如 const list = Array.isArray(data) ? data : []。
- 禁止 eval、new Function。脚本放在 body 末尾，访问的元素必须存在于 HTML 中。
- 输出前自查：打开即可见内容，每个按钮和键盘操作都有对应实现。`;

const GENERATE_SYSTEM = `你是网页应用工程师。根据需求和实现步骤生成一个可直接运行的单文件应用。
${RULES}
6. 功能要能真正操作，控制在 600 行以内。
7. 严格按给定步骤的顺序实现；每开始实现一步，先单独输出一行注释 <!--STEP:n-->（n 是该步骤的序号），再写这一步的代码；全部步骤完成后输出 <!--STEP:DONE-->。`;

const MODIFY_SYSTEM = `你是网页应用工程师。根据修改要求更新现有的单文件应用，输出修改后的完整 HTML。
${RULES}
6. 保留原有功能和原有数据键，兼容旧数据格式，修改后用户已保存的数据不能丢。
7. 只改与修改要求相关的内容，功能要能真正操作，控制在 600 行以内。`;

const FIX_SYSTEM = `你是网页应用工程师。根据运行时错误或验收失败信息定位并修复现有的单文件应用，输出修复后的完整 HTML。
${RULES}
6. 只做修复失败所需的最小修改，保留原有功能、界面、数据键和已经通过的检查，兼容旧数据格式，不能丢用户数据。
7. 功能要能真正操作，控制在 600 行以内。`;

export function extractHtml(text: string) {
  const start = text.search(/<!doctype html|<html/i);
  const end = text.toLowerCase().lastIndexOf("</html>");
  return start >= 0 && end > start ? text.slice(start, end + 7) : "";
}

const problemText = (problems: Problem[]) => problems.map((p) => p.text).join("；");

// 流式增量解析 <!--STEP:n--> / <!--STEP:DONE--> 进度标记：只认完整注释、只接受递增序号（容忍缺失/重复/乱序）；
// STEP:n 表示开始第 n 步，DONE 表示全部完成（回调收到 Infinity）
export function createMarkerParser(onStep: (n: number) => void) {
  let scanned = "";
  let pending = "";
  let last = 0;
  const scan = () => {
    const re = /<!--\s*STEP:\s*(DONE|\d+)\s*-->/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(scanned))) {
      const value = m[1].toUpperCase();
      const n = value === "DONE" ? Number.POSITIVE_INFINITY : Number(value);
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

type ProduceInput = RunInput & {
  planSteps?: PlanStep[];
  emitMarkers?: boolean;
  // 修改流：首选最小补丁（输入为补丁对话 + 基线 HTML），失败回退全量
  patchFirst?: { messages: ChatMessage[]; html: string };
};

// 阶梯式生成：
// - 全量优先（generate/fix）：全量生成（带进度标记）→ 校验失败 → 归属步骤 → 最小补丁重试 → 回退定向全量重试
// - 补丁优先（modify）：最小补丁 → 应用/校验失败 → 回退全量重试（与全量优先的兜底一致，成功率底线不变）
// 仍失败报错保留当前版本；每次模型调用前检查停止信号并计限流额度
async function produce(messages: ChatMessage[], input: ProduceInput, emit: Emit) {
  emit("step", { text: input.action });
  let html = "";
  let problems: Problem[] = [];
  let stepIndex: number | null = null;
  let stepLabel = "";
  let firstText = "";

  if (input.patchFirst) {
    emit("step", { text: "正在生成最小修改补丁" });
    const patchOut = await callModel(input.patchFirst.messages, input, emit);
    firstText = patchOut.text;
    html = input.patchFirst.html;
    const patched = applyPatch(html, patchOut.text);
    if (patched) {
      emit("step", { text: "检查补丁结果" });
      problems = findProblems(patched, patchOut.finishReason);
      if (!problems.length) {
        emit("step", { text: "补丁应用成功，检查通过" });
        return patched;
      }
      html = patched;
    } else {
      problems = [{ code: "patch-failed", text: "未输出可应用的修改补丁" }];
    }
  } else {
    const parser = input.planSteps?.length && input.emitMarkers
      ? createMarkerParser((n) => emit("step_progress", {
        index: Number.isFinite(n) ? n - 1 : (input.planSteps?.length ?? 0),
      }))
      : null;
    const first = await callModel(messages, input, emit, (chunk) => parser?.push(chunk));
    parser?.finish();
    firstText = first.text;
    html = stripStepMarkers(extractHtml(first.text));
    problems = findProblems(html, first.finishReason);
    if (!problems.length) return html;
    emit("step", { text: "检查生成结果" });

    stepIndex = attributeProblems(problems, input.planSteps);
    stepLabel = stepIndex !== null && input.planSteps?.[stepIndex]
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
  }

  // 回退：全量重试（沿用原始对话，带问题反馈与步骤聚焦）
  emit("step_retrying", { index: stepIndex });
  emit("step", { text: `${stepLabel ? `针对${stepLabel} ` : ""}重新生成完整应用` });
  messages.push(
    { role: "assistant", content: firstText },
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
    ? `\n\n请按以下步骤实现：\n${input.plan.map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `（完成标准：${s.criteria}）` : ""}`).join("\n")}\n\n每步开始前先输出对应的 <!--STEP:n--> 注释，全部完成后输出 <!--STEP:DONE-->。`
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
  // 修改流：首选最小补丁（只输出 SEARCH/REPLACE 块，省 token、更快），失败回退全量重试
  const patchMessages: ChatMessage[] = [
    { role: "system", content: PATCH_SYSTEM },
    { role: "user", content: `${content}\n请输出修改补丁。` },
  ];
  return produce(messages, { ...input, action: "正在修改代码", patchFirst: { messages: patchMessages, html: input.html } }, emit);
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

// 验收失败的定向修复：优先只改失败相关片段（SEARCH/REPLACE），补丁不可用或校验不过再回退全量修复。
// 与修改流共用 produce 的补丁优先阶梯，避免每次都把整份 HTML 重写一遍。
export function repair(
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
  const content = `当前应用的完整 HTML：\n${input.html}${conversation}${input.plan ? `\n\n当前计划：\n${input.plan}` : ""}\n\n验收未通过项：\n${input.error}\n请只修复这些未通过项，保持其他功能、界面、数据键不变；如果失败描述是“已经渲染，但被其他内容遮挡或裁切，页面上看不到”，请优先检查 clip-path、overflow、z-index、定位、宽高和旋转几何（例如轮盘扇区角度与旋转步进不匹配导致相邻扇区互相覆盖），不要只改字体或文案。请输出完整 HTML。`;
  const messages: ChatMessage[] = [{ role: "system", content: FIX_SYSTEM }, { role: "user", content }];
  const patchMessages: ChatMessage[] = [
    { role: "system", content: PATCH_SYSTEM },
    {
      role: "user",
      content: `${content}\n\n请输出最小修复补丁（只改与未通过项相关的片段）；如果无法用补丁表达，再输出完整 HTML 修复说明。`,
    },
  ];
  return produce(
    messages,
    { ...input, action: "正在修复未通过的检查", patchFirst: { messages: patchMessages, html: input.html } },
    emit,
  );
}
