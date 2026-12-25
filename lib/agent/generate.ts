import { writeFileSync, mkdirSync } from "node:fs";
import { escalationAvailable, resolveModelTier, streamChat, type ChatMessage, type ModelTier } from "../llm";
import { assertRunBudget, recordUsage, reserveCall } from "../limit";
import { attributeProblems, type Problem } from "./attribution";
import { extractDiagnosis } from "./diagnosis";
import { applyPatch, PATCH_SYSTEM, stripStepMarkers } from "./patch";
import { DESIGN_BASE_GUIDE } from "./designBase";
import { formatSpecForPrompt, type GenerationSpec } from "./specFormat";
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

const GENERATE_CORE = `输出要求：
1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾，不要解释，不要代码块标记。
2. CSS 和 JS 全部内联，不引用任何外部脚本、样式、字体或图片。
3. 需要保存数据时，只用 await window.appStorage.get(key) 和 await window.appStorage.set(key, value)；禁止使用 localStorage、sessionStorage、IndexedDB。
4. 单文件应用没有多页面：<a> 的 href 禁止指向站内路径（如 /about.html、./x）；页面切换用视图切换或页内锚点（#id），占位交互用按钮；确实需要外链时用 href="https://…" target="_blank" rel="noopener noreferrer"。
5. 禁止 eval、new Function；脚本放在 body 末尾，访问的元素必须存在于 HTML 中；禁止空脚本、占位注释、省略代码或 TODO。`;

const GENERATE_ARCH = `工程稳定性（按这个模式写 JS）：
- 单一状态对象 state + 渲染函数 render()：界面由 state 推导，事件只改 state 再 render()，不要到处直接改 DOM。
- 事件用容器级事件委托（data-action / data-id），重绘列表不丢监听。
- 启动时先同步渲染完整界面，再异步 load()；读取放 try/catch，null 或格式不符用默认值；加载态（骨架或 spinner）在 finally 里一定清除。
- 写操作先禁用/loading（atomsUI.setBusy(el, true)），成功给反馈，失败可在原处重试；用户输入渲染前转义（textContent 或 esc）。
- 不依赖 hover 才能操作；键盘 Enter 可提交、ESC 可关闭弹层；不要有阻塞主线程的循环。`;

const GENERATE_DESIGN = `视觉交互设计（页面会被按 完整性 / 功能可用 / 视觉交互一致性 / 移动端体验 评估）：
- 先确定与需求气质匹配的视觉方向（如记账=清爽克制、手账=温暖纸张感、游戏=活泼高对比），不要所有页面一个模板；在 :root 覆盖基座颜色/圆角 token 表达主题，主色不超过 3–5 个且对比度达 AA。
- 排版：系统字体（最多 2 种）；清晰层级（页面标题 28–36px、区块标题 18–22px、正文 14–16px、辅助 12–13px）；行高 1.5–1.65；每屏一个主操作。
- 布局：移动优先（375px 不横向溢出），内容用 .container 限制宽度；8pt 间距节奏（4/8/12/16/24/32）；卡片/边框/阴影克制一致；避免紫/罗兰渐变、用 emoji 当图标、通用居中卡片堆叠。
- 状态完整：空状态有说明与主操作入口；加载用 .skeleton/.spinner；错误就近显示原因和重试；成功有明确反馈。
- 交互反馈：每个可点击元素有 hover/active/focus-visible/disabled 状态（基座已提供 .btn 等）；操作即时反馈——列表更新、按钮 loading、atomsUI.toast 或内联提示；删除等危险操作调用 atomsUI.confirm；弹层用原生 dialog.dialog 并支持 ESC/遮罩关闭。
- 动效：状态切换 120–240ms（用 --duration-* / --ease-* token），不过度弹跳；基座已处理 prefers-reduced-motion。`;

const GENERATE_COMPLETENESS = `功能完整性：
- 逐项实现「页面实现规格」里的全部 views / controls / data / states / interactions；控件 id 必须原样写入对应元素的 id 属性，按钮和标签文案与规格一致，数据键用规格里的 key。如果某个操作在列表/表格每一行重复出现（如每行删除、勾选），沿用规格里的文案与行为，用 data-action + 唯一后缀 id/class 实现，不必强求单一 id。
- 每个按钮、输入框、筛选项、开关都对应真实行为，不留“点击无反应”；所有视图和弹层都有可达入口与返回路径。
- 数据跨刷新保留；删除/编辑后相关统计、计数和空状态同步更新。`;

const GENERATE_SELF_CHECK = `输出前自查（逐条确认）：
- 打开即有可见内容，无空白、无未捕获错误；无外链、无 localStorage、无占位代码或省略注释。
- 规格里的控件 id、文案、数据键全部出现且可用；每个按钮都有实现。
- 加载态在完成或失败后消失；空/错误/成功状态齐全；危险操作有确认；操作有可见反馈。
- 375px 宽度无横向溢出；触控目标 ≥44px；键盘可完成主流程；刷新后数据仍在。
- 最后一行是 </html>。`;

const GENERATE_SKELETON = `参考实现骨架（只示范结构、进度标记位置与基座用法，视觉方向、文案和内容按需求与规格自由设计，不要照抄示例文案；示例中的 <!--STEP:n--> 请按实际计划的步骤数替换编号）：
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>标题</title>
<style>
  :root { --color-primary: #2563eb; --radius-md: 12px; } /* 覆盖基座 token 做主题 */
  .page { max-width: 560px; margin-inline: auto; padding: var(--space-4); }
</style>
</head>
<body>
<!--STEP:1-->
  <main class="page stack">
    <header><h1>标题</h1><p class="muted">一句话说明</p></header>
    <section class="card stack" id="view-home">
      <div class="field"><label for="todo-input">添加一条待办</label><input class="input" id="todo-input" placeholder="例如：买菜"></div>
      <button class="btn btn-primary" id="add-btn" type="button">添加</button>
      <ul class="list" id="todo-list"></ul>
      <div class="empty" id="todo-empty" hidden><p class="empty-title">还没有内容</p><p>添加第一条试试</p></div>
    </section>
  </main>
<!--STEP:2-->
  <script>
  (function () {
    "use strict";
    var STORAGE_KEY = "todo_items_v1";
    var state = { items: [], loading: true };
    function el(id) { return document.getElementById(id); }
    function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }
    function render() {
      el("todo-empty").hidden = state.loading || state.items.length > 0;
      el("todo-list").innerHTML = state.items.map(function (item) {
        return '<li class="list-item" data-id="' + item.id + '">' + esc(item.text) + '</li>';
      }).join("");
    }
    async function load() {
      try { var data = await window.appStorage.get(STORAGE_KEY); state.items = Array.isArray(data) ? data : []; }
      catch (e) { state.items = []; }
      finally { state.loading = false; render(); }
    }
    document.addEventListener("click", async function (e) {
      var btn = e.target.closest("#add-btn"); if (!btn) return;
      var input = el("todo-input"), text = input.value.trim(); if (!text) return;
      state.items.push({ id: Date.now(), text: text }); render(); input.value = "";
      window.atomsUI.toast("已添加", { type: "success" });
      try { await window.appStorage.set(STORAGE_KEY, state.items); }
      catch (err) { window.atomsUI.toast("保存失败，请重试", { type: "error" }); }
    });
    render(); load();
  })();
  </script>
<!--STEP:DONE-->
</body>
</html>`;

const GENERATE_SYSTEM = `你是网页应用工程师。根据需求、实现计划与页面规格，生成一个可直接运行、视觉与交互完整的高质量单文件应用。

【步骤标记协议（最高优先级）】严格按给定步骤的顺序实现：每开始实现一步，先单独输出一行注释 <!--STEP:n-->（n 是该步骤的序号），再写这一步的代码；全部步骤完成后单独输出一行 <!--STEP:DONE-->。漏标会导致步骤进度无法展示。
${GENERATE_CORE}
${GENERATE_ARCH}
视觉交互设计基座（会自动注入到页面 <head>，不要重复写基座 CSS/JS，直接用下面的类名、token 与 atomsUI）：
${DESIGN_BASE_GUIDE}
${GENERATE_DESIGN}
${GENERATE_COMPLETENESS}
${GENERATE_SELF_CHECK}
${GENERATE_SKELETON}
再次提醒步骤标记协议：每开始一步输出 <!--STEP:n-->，全部完成后输出 <!--STEP:DONE-->（漏标不影响应用运行，但步骤进度只能整体完成）。建议完整优先，尽量控制在 800 行以内。`;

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

// 规格契约/重复 id 属于提示性检查：首次发现会尝试重试，重试后仍存在也接受可用页面，
// 不因规格或模型命名偏差阻止保存（与「页面可用即保存」一致）。
const ADVISORY_PROBLEM_CODES = new Set(["spec-missing", "duplicate-id"]);
const isAdvisoryProblem = (problem: Problem) => ADVISORY_PROBLEM_CODES.has(problem.code);
const blockingProblems = (problems: Problem[]) => problems.filter((problem) => !isAdvisoryProblem(problem));
const advisoryNote = (problems: Problem[]) => `页面已保留（以下提示项未完全满足：${problemText(problems)}），请人工预览确认`;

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
  spec?: GenerationSpec | null;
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
      problems = findProblems(patched, patchOut.finishReason, { spec: input.spec });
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
    problems = findProblems(html, first.finishReason, { spec: input.spec });
    if (!problems.length) return finish(html, firstText);
    emit("step", { text: "检查生成结果" });

    stepIndex = attributeProblems(blockingProblems(problems), input.planSteps);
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
        { role: "user", content: `原始需求：${requirement}\n现有应用 HTML：\n${html}\n\n问题（${stepLabel}）：${problemText(blockingProblems(problems).length ? blockingProblems(problems) : problems)}\n请输出修复补丁。` },
      ];
      const patchOut = await run(patchRequest);
      firstText = `${firstText}\n${patchOut.text}`;
      const patched = applyPatch(html, patchOut.text);
      if (patched) {
        const remaining = findProblems(patched, patchOut.finishReason, { spec: input.spec });
        if (!remaining.length) {
          emit("step", { text: "补丁修复完成，检查通过" });
          return finish(patched, patchOut.text);
        }
        if (!blockingProblems(remaining).length) {
          emit("step", { text: advisoryNote(remaining) });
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
  const finalProblems = findProblems(finalHtml, out.finishReason, { spec: input.spec });
  if (!finalProblems.length) return finish(finalHtml, out.text);
  const finalBlocking = blockingProblems(finalProblems);
  if (!finalBlocking.length) {
    emit("step", { text: advisoryNote(finalProblems) });
    return finish(finalHtml, out.text);
  }
  throw new Error(`${stepLabel ? `${stepLabel} ` : ""}未通过检查：${problemText(finalBlocking)}`);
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
  input: { prompt: string; plan?: PlanStep[]; spec?: GenerationSpec | null; ownerId: string; ip: string; runId: string; signal?: AbortSignal; tier?: ModelTier },
  emit: Emit,
): Promise<Produced> {
  const plan = input.plan?.length
    ? `\n\n请按以下步骤实现：\n${input.plan.map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `（完成标准：${s.criteria}）` : ""}`).join("\n")}\n\n每步开始前先输出对应的 <!--STEP:n--> 注释，全部完成后输出 <!--STEP:DONE-->。`
    : "";
  const spec = input.spec ? formatSpecForPrompt(input.spec) : "";
  const messages: ChatMessage[] = [{ role: "system", content: GENERATE_SYSTEM }, { role: "user", content: input.prompt + plan + spec }];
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
