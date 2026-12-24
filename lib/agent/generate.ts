import { writeFileSync, mkdirSync } from "node:fs";
import { escalationAvailable, resolveModelTier, streamChat, type ChatMessage, type ModelTier } from "../llm";
import { assertRunBudget, recordUsage, reserveCall } from "../limit";
import { attributeProblems, type Problem } from "./attribution";
import { extractDiagnosis } from "./diagnosis";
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
- 脚本必须写出完整可执行代码，禁止空脚本、占位注释、省略代码、TODO 或“后续由分步注释分段”之类的占位写法。
- 输出前自查：打开即可见内容，每个按钮和键盘操作都有对应实现，加载态在数据读取完成或失败后必须清除。`;

const GENERATE_SYSTEM = `你是网页应用工程师。根据需求和实现步骤生成一个可直接运行的单文件应用。
${RULES}
6. 功能要能真正操作，控制在 600 行以内。
7. 严格按给定步骤的顺序实现；每开始实现一步，先单独输出一行注释 <!--STEP:n-->（n 是该步骤的序号），再写这一步的代码；全部步骤完成后输出 <!--STEP:DONE-->。`;

const MODIFY_SYSTEM = `你是网页应用工程师。根据修改要求更新现有的单文件应用，输出修改后的完整 HTML。
${RULES}
6. 保留原有功能和原有数据键，兼容旧数据格式，修改后用户已保存的数据不能丢。
7. 只改与修改要求相关的内容，功能要能真正操作，控制在 600 行以内。
8. 你无法访问网络或 GitHub，不要声称搜索过；只能依据给定 HTML、目标条件、历史尝试摘要与诊断证据推理。
9. 先对比历史尝试摘要与本次目标条件：相同条件未满足时不要重复已经失败的改法，换根因假设或实现方式；不要只微调字号/宽度。
10. 先诊断再改代码：在补丁或完整 HTML 之前，用两行输出「根因：…」和「依据：…」（各不超过 100 字），给出根因假设和页面/诊断依据。`;

const FIX_SYSTEM = `你是网页应用工程师。根据运行时错误或验收失败信息定位并修复现有的单文件应用，输出修复后的完整 HTML。
${RULES}
6. 只做修复失败所需的最小修改，保留原有功能、界面、数据键和已经通过的检查，兼容旧数据格式，不能丢用户数据。
7. 功能要能真正操作，控制在 600 行以内。
8. 你无法访问网络或 GitHub，不要声称搜索过；只能依据给定 HTML、失败证据、目标条件和历史尝试摘要推理。
9. 先输出「根因：…」「依据：…」两行，再输出补丁或完整 HTML；对比历史尝试，不要重复已经失败的改法。`;

const DIAGNOSE_SYSTEM = `你是前端故障诊断专家。根据目标条件、验收失败证据、页面诊断和之前的尝试摘要，重新判断根因。
只输出简短诊断（不要代码、不要完整 HTML、不要长篇复述）：
根因：一句话假设
依据：列出页面诊断/失败证据中支持该假设的事实
改法：换什么实现方式或重写哪个组件/区域（避免之前失败的方向）
控制在 300 字以内。`;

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
  ownerId: string; ip: string; runId: string; action: string; signal?: AbortSignal; tier?: ModelTier;
};

type ModelCall = Awaited<ReturnType<typeof streamChat>> & { resolvedModel: string; resolvedTier: ModelTier };

// 单次模型调用：预算检查、占额度、按模型档位调用、强模型接口失败回落默认模型一次、记录用量；BENCH_OUTPUT_DIR 存在时留存输出
async function callModel(
  messages: ChatMessage[],
  input: RunInput,
  emit: Emit,
  onDelta?: (chunk: string) => void,
  tierOverride?: ModelTier,
): Promise<ModelCall> {
  let tier: ModelTier = tierOverride ?? input.tier ?? "default";
  for (let attempt = 0; attempt < 2; attempt++) {
    if (input.signal?.aborted) throw new Error("已停止生成");
    assertRunBudget(input.runId);
    const usageId = reserveCall(input.ownerId, input.ip, input.runId);
    const started = Date.now();
    try {
      const out = await streamChat(messages, (text) => {
        emit("delta", { length: text.length });
        onDelta?.(text);
      }, input.signal, { tier });
      recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started, out.model, out.tier);
      if (input.signal?.aborted) throw new Error("已停止生成");
      const benchDir = process.env.BENCH_OUTPUT_DIR;
      if (benchDir) {
        try {
          mkdirSync(benchDir, { recursive: true });
          const file = `${benchDir}/${input.runId}-${usageId.slice(0, 8)}-${Date.now()}.txt`;
          writeFileSync(file, JSON.stringify({ messages, text: out.text, finishReason: out.finishReason, tier: out.tier, model: out.model }, null, 2));
        } catch {}
      }
      return {
        ...out,
        resolvedModel: out.model ?? resolveModelTier(tier).model,
        resolvedTier: out.tier ?? (resolveModelTier(tier).tier === "strong" ? "strong" : "default"),
      };
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      // 增强模型接口本身失败时回退默认模型一次，不把原本可继续的任务直接打断
      if (tier === "strong" && attempt === 0 && escalationAvailable()) {
        emit("step", { text: "增强模型调用失败，回退默认模型重试" });
        tier = "default";
        continue;
      }
      throw error;
    }
  }
  throw new Error("模型调用失败");
}

export type Produced = {
  html: string;
  model: string;
  tier: ModelTier;
  diagnosis: string;
  strategy: string;
};

type ProduceInput = RunInput & {
  planSteps?: PlanStep[];
  emitMarkers?: boolean;
  // 修改流：首选最小补丁（输入为补丁对话 + 基线 HTML），失败回退全量
  patchFirst?: { messages: ChatMessage[]; html: string };
  strategy?: string;
};

// 阶梯式生成：全量优先（generate/fix）或补丁优先（modify/repair），失败重试仍不通过则报错保留当前版本
async function produce(messages: ChatMessage[], input: ProduceInput, emit: Emit): Promise<Produced> {
  emit("step", { text: input.action });
  let html = "";
  let problems: Problem[] = [];
  let stepIndex: number | null = null;
  let stepLabel = "";
  let firstText = "";
  let lastModel = resolveModelTier(input.tier ?? "default").model;
  let lastTier: ModelTier = resolveModelTier(input.tier ?? "default").tier;
  const strategy = input.strategy ?? (input.tier === "strong" ? "alternative-implementation" : "minimal-patch");
  const finish = (finalHtml: string, text: string): Produced => ({
    html: finalHtml,
    model: lastModel,
    tier: lastTier,
    diagnosis: extractDiagnosis(text),
    strategy,
  });
  const run = async (request: ChatMessage[], onDelta?: (chunk: string) => void) => {
    const out = await callModel(request, input, emit, onDelta, input.tier);
    lastModel = out.resolvedModel;
    lastTier = out.resolvedTier;
    return out;
  };

  if (input.patchFirst) {
    emit("step", { text: "正在生成最小修改补丁" });
    const patchOut = await run(input.patchFirst.messages);
    firstText = patchOut.text;
    html = input.patchFirst.html;
    const patched = applyPatch(html, patchOut.text);
    if (patched) {
      emit("step", { text: "检查补丁结果" });
      problems = findProblems(patched, patchOut.finishReason);
      if (!problems.length) {
        emit("step", { text: "补丁应用成功，检查通过" });
        return finish(patched, firstText);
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
    const first = await run(messages, (chunk) => parser?.push(chunk));
    parser?.finish();
    firstText = first.text;
    html = stripStepMarkers(extractHtml(first.text));
    problems = findProblems(html, first.finishReason);
    if (!problems.length) return finish(html, firstText);
    emit("step", { text: "检查生成结果" });

    stepIndex = attributeProblems(problems, input.planSteps);
    stepLabel = stepIndex !== null && input.planSteps?.[stepIndex]
      ? `步骤 ${stepIndex + 1}「${input.planSteps[stepIndex].title}」`
      : "";
    emit("step_failed", { index: stepIndex, problems: problems.map((p) => p.text) });

    if (stepIndex !== null) {
      emit("step_retrying", { index: stepIndex });
      emit("step", { text: `正在生成最小修复补丁（${stepLabel}）` });
      const requirement = messages.find((m) => m.role === "user")?.content ?? "";
      const patchRequest: ChatMessage[] = [
        { role: "system", content: PATCH_SYSTEM },
        { role: "user", content: `原始需求：${requirement}\n现有应用 HTML：\n${html}\n\n问题（${stepLabel}）：${problemText(problems)}\n请输出修复补丁。` },
      ];
      const patchOut = await run(patchRequest);
      firstText = `${firstText}\n${patchOut.text}`;
      const patched = applyPatch(html, patchOut.text);
      if (patched) {
        const remaining = findProblems(patched, patchOut.finishReason);
        if (!remaining.length) {
          emit("step", { text: "补丁修复完成，检查通过" });
          return finish(patched, patchOut.text);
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
  const out = await run(messages);
  const finalHtml = stripStepMarkers(extractHtml(out.text));
  const finalProblems = findProblems(finalHtml, out.finishReason);
  if (!finalProblems.length) return finish(finalHtml, out.text);
  throw new Error(`${stepLabel ? `${stepLabel} ` : ""}未通过检查：${problemText(finalProblems)}`);
}

type CommonEditInput = {
  history: { role: string; content: string }[];
  plan?: string;
  condition?: string;
  ledger?: string;
  draftNote?: string;
  tier?: ModelTier;
};

function conversationBlock(history: { role: string; content: string }[]) {
  const recent = history.slice(-6);
  return recent.length
    ? `\n\n最近的对话：\n${recent.map((m) => `${m.role === "user" ? "用户" : "助手"}：${m.content}`).join("\n")}`
    : "";
}

function contextBlock(input: CommonEditInput) {
  return [
    input.draftNote ? `\n\n${input.draftNote}` : "",
    input.condition ? `\n\n${input.condition}` : "",
    input.ledger ? `\n\n${input.ledger}` : "",
    input.plan ? `\n\n当前计划：\n${input.plan}` : "",
  ].join("");
}

export function generate(
  input: { prompt: string; plan?: PlanStep[]; ownerId: string; ip: string; runId: string; signal?: AbortSignal; tier?: ModelTier },
  emit: Emit,
): Promise<Produced> {
  const plan = input.plan?.length
    ? `\n\n请按以下步骤实现：\n${input.plan.map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `（完成标准：${s.criteria}）` : ""}`).join("\n")}\n\n每步开始前先输出对应的 <!--STEP:n--> 注释，全部完成后输出 <!--STEP:DONE-->。`
    : "";
  const messages: ChatMessage[] = [{ role: "system", content: GENERATE_SYSTEM }, { role: "user", content: input.prompt + plan }];
  return produce(messages, { ...input, action: "正在按计划生成代码", planSteps: input.plan, emitMarkers: true }, emit);
}

export function modify(
  input: CommonEditInput & {
    instruction: string;
    html: string;
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
    baseVersionSeq?: number | null;
  },
  emit: Emit,
): Promise<Produced> {
  const baseLabel = input.baseVersionSeq ? `当前已保存版本 v${input.baseVersionSeq}` : "当前应用";
  const content = `当前应用的完整 HTML：\n${input.html}${conversationBlock(input.history)}${contextBlock(input)}${input.draftNote ? "" : `\n\n编辑基线：${baseLabel}`}\n\n本次修改要求：${input.instruction}\n请先给出「根因：…」「依据：…」两行，再输出修改补丁。`;
  const messages: ChatMessage[] = [{ role: "system", content: MODIFY_SYSTEM }, { role: "user", content }];
  const patchMessages: ChatMessage[] = [
    { role: "system", content: PATCH_SYSTEM },
    { role: "user", content: `${content}` },
  ];
  return produce(messages, {
    ...input,
    action: "正在修改代码",
    patchFirst: { messages: patchMessages, html: input.html },
    strategy: "minimal-patch",
  }, emit);
}

export function fix(
  input: CommonEditInput & {
    error: string;
    html: string;
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
  },
  emit: Emit,
): Promise<Produced> {
  const content = `当前应用的完整 HTML：\n${input.html}${conversationBlock(input.history)}${contextBlock(input)}\n\n运行时错误：${input.error}\n请定位原因并输出修复后的完整 HTML。`;
  const messages: ChatMessage[] = [{ role: "system", content: FIX_SYSTEM }, { role: "user", content }];
  return produce(messages, { ...input, action: "正在修复报错", strategy: "fix-error" }, emit);
}

// 验收失败后的定向修复：注入目标条件、历史尝试摘要和诊断，按策略（补丁/重写组件/换实现）修改
export function repair(
  input: CommonEditInput & {
    error: string;
    html: string;
    diagnosis?: string;
    strategy?: "minimal-patch" | "rediagnose-rewrite" | "alternative-implementation";
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
  },
  emit: Emit,
): Promise<Produced> {
  const strategy = input.strategy ?? "minimal-patch";
  const strategyBlock = strategy === "alternative-implementation"
    ? "【本次修复策略：换一种实现方式】前面的改法已经失败，禁止重复之前失败的实现方向或只做同样的微调；请从根因出发换一种数据结构、布局方式、绘制方式或事件处理方式，并保持其他功能、界面和数据键不变。"
    : strategy === "rediagnose-rewrite"
      ? "【本次修复策略：根据诊断重写出问题的组件/区域】不要只调字号/宽度/文案；按诊断定位到的根因，重写相关结构、样式或函数。"
      : "【本次修复策略：最小修复】只改与未通过项相关的片段。";
  const diagnosisBlock = input.diagnosis ? `\n\n根因诊断（上一轮单独诊断的结论，必须据此修复）：\n${input.diagnosis}` : "";
  const content = `当前应用的完整 HTML：\n${input.html}${conversationBlock(input.history)}${contextBlock(input)}${diagnosisBlock}\n\n验收未通过项：\n${input.error}\n请只修复这些未通过项，保持其他功能、界面、数据键不变（历史遗留项不用管）。如果失败描述是“已经渲染，但被其他内容遮挡或裁切，页面上看不到”，优先检查 clip-path、overflow、z-index、定位、宽高和旋转几何（例如轮盘扇区角度与旋转步进不匹配导致相邻扇区互相覆盖），不要只改字体或文案。\n${strategyBlock}\n请输出修复后的完整 HTML。`;
  const messages: ChatMessage[] = [{ role: "system", content: FIX_SYSTEM }, { role: "user", content }];
  const patchMessages: ChatMessage[] = [
    { role: "system", content: PATCH_SYSTEM },
    {
      role: "user",
      content: `${content}\n\n请先输出「根因：…」「依据：…」两行，再输出最小修复补丁；如果无法用补丁表达，再回退完整 HTML 修复说明。`,
    },
  ];
  const tier: ModelTier = strategy === "alternative-implementation" ? "strong" : (input.tier ?? "default");
  return produce(
    messages,
    { ...input, tier, action: strategy === "alternative-implementation" ? "正在换一种实现方式修复" : "正在修复未通过的检查", patchFirst: { messages: patchMessages, html: input.html }, strategy },
    emit,
  );
}

export async function diagnoseFailure(
  input: CommonEditInput & {
    error: string;
    html: string;
    ownerId: string;
    ip: string;
    runId: string;
    signal?: AbortSignal;
  },
  emit: Emit,
): Promise<{ diagnosis: string; model: string; tier: ModelTier }> {
  emit("step", { text: "正在重新诊断根因" });
  const content = `【目标与失败证据】\n${input.condition ?? ""}\n\n【验收未通过项】\n${input.error}${input.ledger ? `\n\n${input.ledger}` : ""}\n\n当前应用完整 HTML：\n${input.html}\n\n请只输出「根因：…」「依据：…」「改法：…」的简短诊断，不要代码。`;
  const out = await callModel(
    [{ role: "system", content: DIAGNOSE_SYSTEM }, { role: "user", content }],
    { ...input, action: "正在重新诊断根因", tier: input.tier ?? "default" },
    emit,
  );
  return {
    diagnosis: (out.text.trim() || "未提供明确诊断").slice(0, 1200),
    model: out.resolvedModel,
    tier: out.resolvedTier,
  };
}
