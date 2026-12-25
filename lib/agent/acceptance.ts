import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { streamChat, type ChatMessage } from "../llm";
import { assertRunBudget, recordUsage, reserveCall } from "../limit";
import {
  MAX_FLOWS,
  MAX_STEPS,
  cssSelectorIssues,
  describeStep,
  extractJsonObjects,
  flowLintWarnings,
  isAssertionStep,
  normalizeFlows,
  normalizeStep,
  parseCompileOutput,
  parseReviewOutput,
  type AcceptanceFlow,
  type CompileResult,
  type RemovedFlow,
  type VerifyStep,
} from "../verify/spec";
import type { PlanStep } from "./plan";
import { formatSpecBlock, type GenerationSpec } from "./specFormat";

const SYSTEM = `你是自动化验收工程师。你的任务是把已经确定的验收标准翻译成浏览器里的操作与断言，不评价代码好坏，不改变预期结果。

只输出 JSON，不要解释、不要代码块标记，格式：
{"flows":[{"id":"短英文id","title":"发给用户看的中文标题","criterion":"对应标准原文","steps":[...]}],"removed":[]}

可用步骤（target 是定位器，至少给一个字段）：
- {"act":"fill","desc":"在邮箱输入框输入邮箱","target":{...},"value":"输入内容"}
- {"act":"click","desc":"点击开始抽奖按钮","target":{...}}
- {"act":"press","desc":"按回车提交","key":"Enter","target":{...}}（target 可省略，表示当前焦点）
- {"act":"select","desc":"选择下拉选项","target":{...},"value":"选项值"}
- {"act":"expectVisible","desc":"看到中奖结果弹窗","target":{...}}
- {"act":"expectHidden","desc":"弹窗不再显示","target":{...}}
- {"act":"expectText","desc":"看到剩余奖品数量","contains":"页面上应出现的文字","target":{...}}（target 省略表示整页）
- {"act":"expectCount","desc":"看到 8 个奖品项","target":{...},"equals":1}（equals/min/max 至少给一个）
- {"act":"expectValue","desc":"输入框保留已输入的手机号","target":{...},"contains":"13800138000"}
- {"act":"expectNonEmpty","desc":"笔记列表里能看到旧笔记内容","target":{...}}（检查该区域里实际显示至少一段非空文字）
- {"act":"expectNoOverflow","desc":"「删除」按钮文字不超出按钮边框","target":{...}}（检查元素内文字/内容没有超出自身边框，用于文字溢出/被挤出去/裁切）
- {"act":"reload","desc":"刷新页面"}

每一步都必须带 desc：给用户看的中文短句（不超过 60 字），准确说明用户在做什么/看到什么，例如“点击开始抽奖按钮”“看到中奖结果弹窗”“出现一条抽奖记录”。desc 中禁止出现 #id、.class、CSS 选择器、代码或测试框架术语。

步骤可选字段 phase："setup"：当流程需要先准备测试数据（如填表、点击新增/保存、确认新记录出现）才能验证后面的编辑/删除/搜索时，把这些前置准备步骤标上 "phase":"setup"，并连续放在流程最前面；真正要验证的目标行为步骤不要标。只读页面或无需数据准备的流程不要使用 phase。

定位器 target 可用字段：
{"css":"准确的 CSS 选择器","text":"按钮或元素文字","role":"button|link|textbox|checkbox|combobox|heading|listitem|option|tab","placeholder":"占位文字","label":"表单控件关联的标签文字（<label for>/包裹 label/aria-label）","testId":"data-testid 值","nth":0}
优先使用 HTML 中真实存在的 id/class 写 css；没有稳定 id/class 时用 role+text 或 placeholder。不要编造不存在的选择器；输出前核对 HTML 中的 id/class，不要把 #recList 写成 #rec。
表单控件定位：下拉框优先 {"role":"combobox","label":"标签文字"} 或真实 id 的 css；输入框用 placeholder 或 label；label 只用于与 input/select/textarea/button 等表单控件关联的标签文字，不要用来定位容器或普通文字。

规则：
1. 只验收需求、计划或修改要求里明确写出的行为。计划列出了验收标准时，一条标准对应一条流程，不要额外扩展范围；没有列出标准时，写 3–4 条覆盖核心操作的流程。最多 ${MAX_FLOWS} 条、每条 ${MAX_STEPS} 步以内。
2. 不要把“游戏胜利/游戏结束、极限边界、特定随机局面”这类难以稳定构造的状态写成流程；优先测用户最常做、能确定复现的操作。不要依赖精确动画时长或随机结果。
3. 断言必须能从页面看见或点击到；不要只断言控制台、变量或注释。
4. 涉及保存的流程，在操作后用 reload 再断言数据仍在页面上。
5. 交互元素优先用 role+text、text、placeholder、label 或稳定的 id；css 只写简单选择器，禁止 :contains、:first-child、:last-child、:nth-child 等伪类，禁止用结构位置定位动态生成的列表项。找不到稳定定位器时，用整页文字断言（expectText 不带 target）。
6. 列表/表格/结果区在空数据时可能不渲染或隐藏：不要一上来就 expectVisible 列表容器；先通过输入框/按钮创建一条数据，再断言这条数据的文字出现。空状态只用页面已有文字断言，或只断言输入框/添加按钮可见。
7. 断言文字必须来自 HTML 中已有的文案或流程里刚输入的值。判断“筛选/分类切换”时，先准备状态不同的两条数据，再切到对应筛选，只断言当前筛选下应该出现的那条文字（整页 expectText）；不要猜没见过的文案，也不要用 expectHidden 断言“不该出现”。
8. 不要用 expectCount 统计整个列表容器里的所有后代；定位到明确的条目元素。只有在关闭弹层/删除固定元素时才用 expectHidden，且目标应为页面原本存在的元素。
9. 单页多视图应用（多个 section/页面用 display:none 切换）：断言订单页、数据看板、结果页或弹层里的内容前，必须先点击进入该视图/打开弹层的按钮（如导航「订单」「埋点」）；reload 后通常回到默认首页，需重新点击导航进入目标视图再断言。不要假设 HTML 里存在但当前隐藏的视图文字会出现在页面上。
10. 打开弹层、抽屉、看板或浮层检查完后，如果后续还要操作被它遮挡的页面元素，先点击关闭按钮（如 ✕/关闭）收起再继续；不要留下浮层压住后面的按钮。
11. 每条流程只走一条主路径，尽量控制在 3–8 步；不要把多个独立功能串成 12 步以上的长链，降低单步偶发失败拖垮整条流程的概率。
12. removed 只在本次修改要求明确取消/替换旧行为时使用：{"id":"旧流程id","reason":"原因","quote":"修改要求里的原话"}。引用必须是修改要求中连续出现的一段文字，不能改写。其余旧流程必须保留原 id、标题、操作顺序、输入和断言，只允许改定位器。
13. removed 为空数组时也要输出 "removed":[]。
14. 异步加载、转圈、延时出现或带动画的场景：断言加载完成后的最终内容（例如结果弹窗、列表项），不要断言“加载中/请稍候”占位或动画中间态；自动验收会等待加载状态和动画结束。
15. 页面里的隐藏弹窗/抽屉要断言可见性时，必须使用真正控制其显示/隐藏的入口（先点击打开，再断言可见；关闭后再继续操作被遮挡的元素）。
16. 轮盘、奖池、商品卡片、分类、列表等多项展示场景：用 expectVisible 分别检查至少 2–3 个不同位置的条目文字（例如转盘选择开头、中间、末尾的奖项），不要只断言一个，避免一个条目可见掩盖其他条目被裁切或遮挡。
17. 检查输入框里的值（如“手机号没有留在输入框”）必须用 expectValue + contains，不要用 expectText：输入框的 value 不会出现在页面文本里。
18. 流程开始需要创建测试数据时，把创建数据的操作和确认新数据出现的断言都标为 "phase":"setup"（连续放在最前面），这样前置失败时可以阻止后续依赖流程继续执行和报错；不要把真正要验证的编辑/删除/搜索步骤标成 setup。
19. 用户要求修复按钮/文字超出边框、溢出、被挤出去、被裁切时，用 expectNoOverflow 检查对应元素，不要只写 expectVisible（元素可见不代表文字没溢出）；需要先进入对应视图或添加数据。`;

const compactHtml = (html: string) => (html.length > 90_000 ? `${html.slice(0, 90_000)}\n<!-- 后文截断 -->` : html);

function previousBlock(previous: AcceptanceFlow[]) {
  if (!previous.length) return "上一版没有验收流程。请根据需求、当前 HTML 和本次要求新写流程。";
  return `上一版验收流程（除定位器外必须保持原样；只有明确取消的行为才移除）：
${JSON.stringify({ flows: previous }, null, 2)}`;
}

function criteriaBlock(plan?: PlanStep[]) {
  const lines = (plan ?? [])
    .map((s, i) => `${i + 1}. ${s.title}${s.criteria ? `｜验收标准：${s.criteria}` : ""}`)
    .join("\n");
  return lines ? `已确认的实现计划与验收标准：\n${lines}\n` : "";
}

function buildMessages(input: {
  mode: "generate" | "modify" | "fix";
  requirement: string;
  instruction: string;
  plan?: PlanStep[];
  previous: AcceptanceFlow[];
  html: string;
  spec?: GenerationSpec;
}): ChatMessage[] {
  let task = "";
  if (input.mode === "generate") {
    task = `请为下面的需求编写验收流程。只想清楚“做到什么算完成”，不要把实现细节和难构造的边界写成检查。
需求：${input.requirement}
${criteriaBlock(input.plan)}${input.spec ? `\n\n${formatSpecBlock(input.spec)}\n编写验收流程时优先使用规格里的控件 id 与文案作为定位器与断言；规格未覆盖的行为以当前 HTML 为准。` : ""}`;
  } else if (input.mode === "modify") {
    task = `请根据本次修改要求更新验收流程：保留旧流程的预期结果，只更新定位器，并为新要求新增流程。
项目原始需求：${input.requirement}
本次修改要求：${input.instruction}
${previousBlock(input.previous)}`;
  } else {
    task = `应用刚做了修复，功能要求没有变化。请保持所有已有流程的预期结果，只根据新 HTML 更新定位器；不要新增、删除或放宽断言。
原始需求：${input.requirement}
修复原因：${input.instruction}
${previousBlock(input.previous)}`;
  }
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: `${task}\n\n当前完整 HTML：\n${compactHtml(input.html)}\n\n只输出 JSON。` },
  ];
}

export type CompileInput = {
  mode: "generate" | "modify" | "fix";
  requirement: string;
  instruction: string;
  plan?: PlanStep[];
  previousFlows?: AcceptanceFlow[];
  html: string;
  spec?: GenerationSpec;
  ownerId: string;
  ip: string;
  runId: string;
  signal?: AbortSignal;
  onStep?: (text: string) => void;
};

async function callModel(messages: ChatMessage[], input: { ownerId: string; ip: string; runId: string; signal?: AbortSignal }): Promise<string> {
  if (input.signal?.aborted) throw new Error("已停止生成");
  assertRunBudget(input.runId);
  const usageId = reserveCall(input.ownerId, input.ip, input.runId);
  const started = Date.now();
  const out = await streamChat(messages, () => {}, input.signal);
  recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started, out.model, out.tier);
  if (input.signal?.aborted) throw new Error("已停止生成");
  const dir = process.env.BENCH_OUTPUT_DIR;
  if (dir) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `acceptance-${input.runId}-${Date.now()}.txt`), out.text);
    } catch {}
  }
  return out.text;
}

// 让模型只负责“把标准变成操作”；旧流程的预期结果由 parseCompileOutput 强制校验，防止模型悄悄删测试
export async function compileAcceptance(input: CompileInput): Promise<CompileResult> {
  const previous = input.previousFlows ?? [];
  const base = buildMessages({
    mode: input.mode,
    requirement: input.requirement,
    instruction: input.instruction,
    plan: input.plan,
    previous,
    html: input.html,
    spec: input.spec,
  });
  input.onStep?.("正在编写验收流程");
  let lastError = "";
  const messages = [...base];
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw = "";
    try {
      raw = await callModel(messages, input);
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      lastError = error instanceof Error ? error.message : "模型调用失败";
      if (attempt === 0) continue;
      break;
    }
    const parsed = parseCompileOutput(raw, {
      mode: input.mode,
      previous,
      instruction: input.instruction,
    });
    if ("flows" in parsed) {
      const prevById = new Map(previous.map((f) => [f.id, f]));
      const flows = parsed.flows.map((flow) => {
        const prev = prevById.get(flow.id);
        const source = input.mode === "generate"
          ? "core" as const
          : input.mode === "fix"
            ? prev?.source ?? "existing" as const
            : prev ? (prev.source === "requested" ? "requested" as const : "existing" as const) : "added" as const;
        return { ...flow, source };
      });
      const selectorIssues = cssSelectorIssues(flows, input.html);
      if (!selectorIssues.length) {
        const warnings = flowLintWarnings(flows, input.html);
        return { flows, removed: parsed.removed, compiled: true, ...(warnings.length ? { warnings } : {}) };
      }
      lastError = `验收流程的定位器在页面中不存在：${selectorIssues.slice(0, 3).join("；")}`;
      if (attempt === 0) {
        messages.push(
          { role: "assistant", content: raw.slice(0, 2000) },
          { role: "user", content: `输出不合格：${lastError}。请对照当前 HTML 里真实存在的 id/class 修正定位器（不要编造选择器），保持预期结果和 desc 的自然语言说明，然后只输出完整 JSON。` },
        );
        continue;
      }
      // 重试后仍编造定位器（例如页面本来就是空白/残缺）：保留流程交给验收暴露问题，
      // 通用检查与失败快照仍会拦截；不在这里直接判生成失败
      const warnings = flowLintWarnings(flows, input.html);
      return { flows, removed: parsed.removed, compiled: true, ...(warnings.length ? { warnings } : {}) };
    }
    lastError = parsed.error;
    if (attempt === 0) {
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        { role: "user", content: `输出不合格：${parsed.error}。请修正后只输出完整 JSON，不要改变已确定的预期结果。` },
      );
    }
  }

  // 修改/修复已有流程时，编译失败退回旧流程（定位器可能不准，但检查标准不降级）；
  // 首次生成没有旧流程可退时也返回空流程：自动验证只是辅助，不能因此丢弃可用页面或阻止生成版本。
  if (previous.length) {
    return {
      flows: previous.map((flow) => ({
        ...flow,
        source: input.mode === "generate"
          ? flow.source ?? "core"
          : input.mode === "fix"
            ? flow.source ?? "existing"
            : flow.source === "requested" ? "requested" as const : "existing" as const,
      })),
      removed: [],
      compiled: false,
      note: `验收流程未能按新页面更新（${lastError.slice(0, 160)}），沿用上一版检查`,
    };
  }
  return {
    flows: [],
    removed: [],
    compiled: false,
    note: `验收流程未生成（${lastError.slice(0, 160)}），自动验证未完成，请以人工走查为准`,
  };
}

const REVIEW_SYSTEM = `你是自动化验收流程修正工程师。应用刚在验收中失败。失败可能是验收流程漏了操作，也可能是应用真的没有实现功能。

你只能做两类输出：
A. 补充/调整操作步骤或定位器：例如单页多视图应用里，断言订单页、数据看板、结果页或弹层前需要先点击进入它的按钮；reload 后通常回到首页，需要重新点击导航进入目标视图；如果失败信息是元素被浮层遮挡，说明前面打开的抽屉/看板/弹层没有关闭，在点击该元素前插入关闭按钮（✕/关闭）的操作。可以在原步骤之间插入新的操作步骤（click/fill/select/press/reload），或更新 target 定位器。如果失败信息是“不是下拉框/不能输入文字”或定位到了整块容器，通常是定位器选中了错误元素：优先把 target 改成 role（下拉框用 combobox、输入框用 textbox）+ label，或用页面中真实存在的 id 写 css，不要因此认为应用缺少功能。
B. 如果根据 HTML 判断应用确实缺少入口/功能/数据，原样返回上一版流程，表示需要修改应用。

绝对禁止：增删流程、删除或改写原有步骤、删除或改写原有断言、新增断言、放宽断言（例如把明确目标改成整页）。上一版的每个步骤必须按原顺序完整保留，只能插入新的操作步骤和改定位器。保留已有步骤的 desc；新增操作步骤也要写中文 desc（不超过 60 字，不出现 #id/.class 选择器）。

只输出 JSON，不要解释：{"flows":[...],"removed":[]}。`;

export type ReviewResult = {
  flows: AcceptanceFlow[];
  compiled: boolean;
  changed: boolean;
  note?: string;
};

// 断言失败时先检查“是不是流程漏了进入视图的步骤”，而不是立刻让模型改应用。
// 校验器保证原有操作/输入/断言一个都不能少或改，只能补操作和定位器，避免把测试改松。
export async function reviewAcceptance(input: CompileInput): Promise<ReviewResult> {
  const previous = input.previousFlows ?? [];
  if (!previous.length) return { flows: previous, compiled: false, changed: false };
  input.onStep?.("正在检查验收流程是否漏了操作");
  const messages: ChatMessage[] = [
    { role: "system", content: REVIEW_SYSTEM },
    {
      role: "user",
      content: `原始需求：${input.requirement}
验收失败：${input.instruction}

上一版流程（原有步骤必须按顺序保留，只能插入操作或改定位器）：
${JSON.stringify({ flows: previous }, null, 2)}

当前完整 HTML：
${compactHtml(input.html)}

只输出 JSON。`,
    },
  ];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw = "";
    try {
      raw = await callModel(messages, input);
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      lastError = error instanceof Error ? error.message : "模型调用失败";
      if (attempt === 0) continue;
      break;
    }
    const parsed = parseReviewOutput(raw, previous);
    if ("flows" in parsed) {
      const flows = parsed.flows.map((flow) => ({
        ...flow,
        source: previous.find((p) => p.id === flow.id)?.source,
      }));
      // 用统一归一化后的结构比较，避免属性顺序/未定义字段差异把“没改动”误判成已修正并触发重复验收
      const normNext = normalizeFlows(flows);
      const normPrev = normalizeFlows(previous);
      const changed = !("flows" in normNext) || !("flows" in normPrev)
        || JSON.stringify(normNext.flows) !== JSON.stringify(normPrev.flows);
      return {
        flows,
        compiled: true,
        changed,
        ...(changed ? {} : { note: "验收流程判断为应用行为问题，保持原流程" }),
      };
    }
    lastError = parsed.error;
    if (attempt === 0) {
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        { role: "user", content: `不合格：${parsed.error}。只能补充操作步骤或改定位器，原有步骤和断言必须按顺序保留；如果应用确实存在问题就原样返回上一版。` },
      );
    }
  }
  return {
    flows: previous,
    compiled: false,
    changed: false,
    note: `验收流程未能确认是否漏步骤（${lastError.slice(0, 160)}），保持原流程`,
  };
}

export function removedFlowSummary(removed: RemovedFlow[]) {
  return removed.length
    ? `已替换 ${removed.length} 项旧检查：${removed.map((r) => `${r.id}（${r.reason}）`).join("、")}`
    : "";
}

const RECOVER_SYSTEM = `你是自动化验收流程的运行时恢复助手。验收流程在真实页面上执行时某一步失败了，可能是流程漏了进入视图、关闭浮层、滚动等中间操作；也可能是应用本身确实有问题。

你只能补充“中间操作”，不能修改、删除或新增任何断言，不能放宽预期结果。允许的操作步骤只有：
- {"act":"click","desc":"点击购物车导航","target":{...}}
- {"act":"fill","desc":"输入内容","target":{...},"value":"..."}
- {"act":"select","desc":"选择选项","target":{...},"value":"..."}
- {"act":"press","desc":"按回车","key":"Enter","target":{...}}（target 可省略）
- {"act":"reload","desc":"刷新页面"}

定位器 target 至少给一个字段，优先用页面可见控件名称：
{"text":"按钮或导航文字","role":"button|link|textbox|combobox|tab|heading","placeholder":"占位文字","label":"标签文字","css":"简单 CSS 选择器","nth":0}

判断规则：
1. 先看“当前页面可见状态”，判断页面是否已经处于失败步骤/后续断言要求的视图或状态。
2. 如果页面还在首页/其他视图、被弹层遮挡、或缺少进入目标视图的前置点击，可以返回 1–3 个插入到失败步骤之前的操作。
3. 如果已经处于预期视图但仍不满足断言，或者应用缺少对应功能，返回空 actions，说明无法通过补操作恢复。
4. 每个步骤必须带 desc（给用户看的中文短句，不出现 #id、.class 或选择器）。

只输出 JSON，不要解释、不要代码块标记：
{"actions":[...],"reason":"简短中文说明"}
如果不需要/无法补充操作：{"actions":[],"reason":"当前页面已在预期视图/无法确认缺少什么操作"}`;

export type RecoverySuggestion = { actions: VerifyStep[]; reason?: string };

function parseRecoveryActions(raw: string): { actions: VerifyStep[]; reason?: string } | { error: string } {
  const objects = extractJsonObjects(raw);
  if (!objects.length) return { error: "输出不是合法 JSON" };
  let lastError = "输出不是合法的恢复 JSON";
  for (const parsed of objects) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const source = parsed as Record<string, unknown>;
    if (!Array.isArray(source.actions)) { lastError = "缺少 actions 数组"; continue; }
    if (source.actions.length > 3) { lastError = "最多只能补充 3 个中间操作步骤"; continue; }
    const actions: VerifyStep[] = [];
    let invalid: string | null = null;
    for (const item of source.actions) {
      const step = normalizeStep(item);
      if (!step) { invalid = "存在格式不正确的操作步骤"; break; }
      if (isAssertionStep(step)) { invalid = "不能补充或修改断言步骤"; break; }
      if (step.act !== "click" && step.act !== "fill" && step.act !== "select" && step.act !== "press" && step.act !== "reload") {
        invalid = `不支持的恢复操作：${step.act}`;
        break;
      }
      actions.push(step);
    }
    if (invalid) { lastError = invalid; continue; }
    const reason = typeof source.reason === "string" && source.reason.trim() ? source.reason.trim().slice(0, 160) : undefined;
    return { actions, ...(reason ? { reason } : {}) };
  }
  return { error: lastError };
}

// 运行时观察-恢复：只根据失败现场和当前页面状态生成“插入到失败步骤之前”的少量操作。
// 断言完全冻结；如果当前页面已在预期视图或无法判断，返回空 actions 交给人工回归。
export async function suggestRecoveryActions(input: {
  flow: AcceptanceFlow;
  failedStepIndex: number;
  failureDetail?: string;
  failureCode?: string;
  pageState?: unknown;
  html: string;
  ownerId: string;
  ip: string;
  runId: string;
  signal?: AbortSignal;
  round?: number;
}): Promise<RecoverySuggestion> {
  const safeIndex = Math.max(0, Math.min(input.flow.steps.length - 1, Math.floor(input.failedStepIndex)));
  const failedStep = input.flow.steps[safeIndex];
  const lines = input.flow.steps.map((step, index) => `${index + 1}. ${index === safeIndex ? "【失败步骤】" : ""}${step.desc || describeStep(step)}`).join("\n");
  const messages: ChatMessage[] = [
    { role: "system", content: RECOVER_SYSTEM },
    {
      role: "user",
      content: `验收流程：${input.flow.title}（${input.flow.id}）
${lines}

失败步骤：第 ${safeIndex + 1} 步「${failedStep?.desc || describeStep(failedStep)}」
失败类型：${input.failureCode || "unknown"}
失败原因：${input.failureDetail || "页面没有达到预期"}
当前恢复轮次：${(input.round ?? 0) + 1}

当前页面可见状态（标题、可见文字摘要、可见控件、弹窗、加载态、报错）：
${JSON.stringify(input.pageState ?? {}, null, 2)}

当前候选完整 HTML（用于核对真实元素/文案，可能截断）：
${compactHtml(input.html).slice(0, 60_000)}

只输出 JSON。`,
    },
  ];
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw = "";
    try {
      raw = await callModel(messages, input);
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      lastError = error instanceof Error ? error.message : "模型调用失败";
      if (attempt === 0) continue;
      break;
    }
    const parsed = parseRecoveryActions(raw);
    if ("actions" in parsed) return parsed;
    lastError = parsed.error;
    if (attempt === 0) {
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        { role: "user", content: `输出不合格：${parsed.error}。只能输出 {"actions":[...],"reason":"..."}，actions 只能是 click/fill/select/press/reload 且最多 3 个，不能包含任何 expect 断言；无需补充时输出空数组。` },
      );
    }
  }
  return { actions: [], reason: `无法生成恢复操作（${lastError.slice(0, 80)}）` };
}


const CONDITION_SYSTEM = `你是自动化验收条件编译工程师。用户对现有页面提出了一个问题，你负责决定这次反馈如何进入修改流程，不评价代码、不修改预期、不帮用户实现功能。

只输出 JSON，不要解释、不要代码块标记。三种合法输出三选一：
1) 能转成浏览器可核对的客观条件：{"mode":"condition","flows":[{"id":"短英文id","title":"中文标题","steps":[...]}]}
（手机/窄屏专属问题时，可在流程对象上加 "viewport":"mobile"，按 390×844 手机视口核对）
2) 反馈具体可执行，但现有条件步骤无法客观核对（颜色、间距、字号、视觉样式、排版观感、交互动效、文案语气等）：{"mode":"direct","summary":"一句话概括要修改的元素和期望效果"}
3) 信息不足，无法判断要改哪个元素或期望结果（例如只说了“优化一下”）：{"mode":"clarify","question":"向用户提出的一个具体问题"}

步骤格式（与验收流程相同，target 至少给一个字段）：
- fill：{"act":"fill","desc":"在输入框输入买牛奶","target":{...},"value":"买牛奶"}
- click：{"act":"click","desc":"点击添加按钮","target":{...}}
- press：{"act":"press","desc":"按回车提交","key":"Enter","target":{...}}
- expectVisible：{"act":"expectVisible","desc":"看到奖项文字手机","target":{...}}
- expectHidden：{"act":"expectHidden","desc":"弹窗消失","target":{...}}
- expectText：{"act":"expectText","desc":"看到已提交文字","contains":"已提交","target":{...}}（target 省略为整页）
- expectCount：{"act":"expectCount","desc":"看到 4 个商品名称","target":{...},"equals":4}
- expectValue：{"act":"expectValue","desc":"输入框保留完整手机号","target":{...},"contains":"13800138000"}
- expectNonEmpty：{"act":"expectNonEmpty","desc":"笔记列表里能看到旧笔记内容","target":{...}}（检查该区域里实际显示至少一段非空文字；target 用列表/文本容器）
- expectNoOverflow：{"act":"expectNoOverflow","desc":"「删除」按钮文字不超出按钮边框","target":{...}}（检查该元素内部的文字/内容没有超出自身边框；用于“文字超出边框/被挤出去/内容溢出/被裁切”）
- reload：{"act":"reload","desc":"刷新页面"}

定位器 target 可用字段：
{"css":"真实存在的简单 id/class 选择器","text":"按钮或元素文字","role":"button|link|textbox|checkbox|combobox|heading|listitem|option|tab","placeholder":"占位文字","label":"表单控件关联的标签文字（<label for>/aria-label）","testId":"data-testid 值","nth":0}

规则：
1. 只针对用户这次反馈的问题写条件；最多 2 条流程、每条最多 14 步。不要扩展需求、不要检查无关功能。
2. 条件必须是客观可核对的界面结果（可见、不可见、文字、数量、输入框里的值、刷新后的状态、元素内文字不溢出边框），每一步带中文 desc（不超过 60 字，不出现 #id/.class/选择器/代码术语）。
3. 反馈描述了多个同类条目（如“有些奖项没文字”“下面两个商品看不到”“多个按钮没反应”“只有一个正常其它都有问题”）时，要逐一检查用户点名或页面上所有同类条目（最多 8 个）；每个条目单独一条断言，方便统计改善进度。不要只抽查一个，也不要追问用户“具体是哪些条目/哪些内容”——直接从 HTML 里找相同标签或 class 的同类元素（如奖项文字、列表项、卡片）逐项检查。
4. 检查输入框里的内容必须用 expectValue，不要用 expectText；检查刷新后数据仍在要加 reload 再断言。
5. 使用页面真实存在的 id/class 和文案，不要编造选择器；需要先进入视图、打开弹层、添加数据时，先写对应操作步骤。不要依赖动画中间态或随机结果。
6. 只有反馈连“要改哪个元素、什么现象或期望”都无法判断时，才返回 mode:"clarify" 并只问一个具体问题。只要反馈指出了具体元素和现象/期望（包括“删除按钮样式有问题”“文字超出边框”“颜色不好看，想改成蓝色”等），即使写不出 condition，也必须返回 mode:"direct"，不要追问用户颜色、位置、背景、边框等细节。
7. 不要假设存在需求里没出现的新功能；只检查用户反馈的现象是否还存在。
8. 反馈说“内容空白/文字看不到/旧数据不显示”，而 HTML 里有对应列表或文本容器、但不知道具体旧数据文字时，不要追问具体文字：用 expectNonEmpty 检查该容器里确实显示了非空文字（必要时先 reload 再检查）；页面有输入/提交/保存操作时，也可以用刚输入的已知内容加 reload 检查功能是否恢复。只有连对应容器和操作都无法定位时才提问。
9. 用户反馈是客观可复现的现象（页面报错、按钮没反应、输入后跳转、文字空白/被裁切被遮挡、文字超出边框/内容溢出、旧数据不显示）时，优先依据当前 HTML 写出能区分“问题存在/问题消失”的条件，不要因为缺少额外细节就放弃。
10. 反馈说按钮/文字“超出边框、溢出、被挤出去、裁切”时，必须用 expectNoOverflow 检查该元素（通常要先进入对应视图或添加数据）；不要只写 expectVisible（元素可见不代表文字没溢出）。如果现有步骤确实无法区分当前版本与修复后版本，返回 mode:"direct"。
11. 不要向用户追问“是手机还是桌面”：默认按桌面视口核对；只有当用户明确提到手机/移动端/小屏，或页面 CSS 有窄屏 @media (max-width:...) 样式且含 position:fixed 浮层/遮挡、反馈又是“按钮点不了/没反应/被挡住/看不到/内容截断”时，才给对应流程加 "viewport":"mobile"（按 390×844 手机视口执行）。桌面视口正常不能否定手机端才出现的问题。`;

export type FeedbackConditionResult =
  | { ok: true; mode: "condition"; flows: AcceptanceFlow[] }
  | { ok: true; mode: "direct"; summary: string }
  | { ok: false; mode: "clarify"; question: string }
  | { ok: false; mode: "error"; error: string };

export async function compileFeedbackCondition(
  input: CompileInput & {
    allowClarify?: boolean;
    refine?: { flows: AcceptanceFlow[]; baselineSatisfied: boolean };
  },
): Promise<FeedbackConditionResult> {
  input.onStep?.("正在判断这条反馈如何修改");
  const narrowMedia = /@media[^{]*max-width\s*:\s*(?:[1-7]\d\d)px/i.test(input.html);
  const fixedOverlay = /position\s*:\s*fixed/i.test(input.html);
  const mobileSymptom = /(手机|移动端|小屏|窄屏|点不|点击.{0,10}(没|没有)(反应|效果)|按钮.{0,10}(没|没有)(反应|效果)|被.{0,6}(挡|遮|覆盖)|遮挡)/.test(input.instruction);
  const needsMobile = narrowMedia && fixedOverlay && mobileSymptom;
  const viewportHint = needsMobile
    ? "\n\n检测提示：当前页面包含窄屏 @media 样式和 fixed 定位元素，反馈涉及按钮点击/遮挡问题，很可能是窄屏专属问题；请给对应流程设置 \"viewport\":\"mobile\"（按 390×844 核对）。"
    : narrowMedia
      ? "\n\n检测提示：当前页面包含窄屏 @media 样式，但不要为了确认手机还是桌面而提问；只有反馈现象明确与手机/窄屏相关时才使用 viewport mobile，否则按默认桌面视口核对。"
      : "";
  const refineHint = input.refine?.baselineSatisfied
    ? `\n\n重要：上一版自动核对条件在当前版本上已经全部满足，无法区分“现在有问题”和“修好后的状态”。请重新判断：
- 如果能够写出在当前版本会失败、修复后会通过的 condition（例如用 expectNoOverflow 检查溢出），返回 mode:"condition"；
- 如果这是具体的视觉/样式/文案修改，现有条件确实无法区分，返回 mode:"direct" 并给出修改摘要；
- 不要返回与上一版完全相同的条件，不要再追问用户。`
    : "";
  const noClarifyHint = input.allowClarify === false
    ? "\n\n用户已经补充过信息或描述过问题，本次禁止返回 mode:\"clarify\"，只能返回 mode:\"condition\" 或 mode:\"direct\"。"
    : "";
  const base: ChatMessage[] = [
    { role: "system", content: CONDITION_SYSTEM },
    {
      role: "user",
      content: `项目原始需求：${input.requirement}
用户本次反馈：${input.instruction}

当前页面 HTML：
${compactHtml(input.html)}${viewportHint}${refineHint}${noClarifyHint}

只输出 JSON。`,
    },
  ];
  let lastError = "";
  let gotOutput = false;
  const messages = [...base];
  const avoidableQuestion = (question: string) =>
    /(手机|小屏|桌面|哪些|哪几个|哪一个|具体.{0,6}(内容|条目|文字|奖项|位置))/.test(question);
  const visualUnverifiable = (question: string) =>
    /(视觉|样式|排版|溢出|边框|颜色|美观|肉眼|主观|无法.{0,6}(客观)?核对)/.test(question);
  const directFallback = (): FeedbackConditionResult => ({
    ok: true,
    mode: "direct",
    summary: (input.instruction.trim() || "按用户描述直接修改").slice(0, 300),
  });
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let raw = "";
    try {
      raw = await callModel(messages, input);
    } catch (error) {
      if (input.signal?.aborted || (error instanceof Error && error.message === "已停止生成")) throw error;
      lastError = error instanceof Error ? error.message : "模型调用失败";
      if (attempt < maxAttempts - 1) continue;
      return { ok: false, mode: "error", error: lastError };
    }
    if (raw.trim()) gotOutput = true;
    const objects = extractJsonObjects(raw);
    let retryReason = "";
    let retryMode: "condition" | "direct" = "condition";
    for (const object of objects) {
      if (!object || typeof object !== "object" || Array.isArray(object)) continue;
      const data = object as Record<string, unknown>;
      const mode = typeof data.mode === "string" ? data.mode : "";
      if (mode === "direct") {
        const summary = typeof data.summary === "string" && data.summary.trim()
          ? data.summary.trim().slice(0, 300)
          : (input.instruction.trim() || "按用户描述直接修改").slice(0, 300);
        return { ok: true, mode: "direct", summary };
      }
      if (mode === "condition" || (!mode && data.automatable === true)) {
        const parsed = normalizeFlows(data.flows);
        if ("error" in parsed) { lastError = parsed.error; continue; }
        if (!parsed.flows.length) { lastError = "至少需要一条反馈条件流程"; continue; }
        if (parsed.flows.length > 2) { lastError = "反馈条件最多 2 条流程"; continue; }
        if (!parsed.flows.some((flow) => flow.steps.some((step) => step.act.startsWith("expect")))) {
          lastError = "反馈条件必须包含可核对的断言步骤";
          continue;
        }
        const flows = parsed.flows.map((flow) => ({
          ...flow,
          steps: flow.steps.map((step) => {
            if (!step.phase) return step;
            const copy = { ...step };
            delete (copy as { phase?: string }).phase;
            return copy;
          }),
          ...(needsMobile ? { viewport: "mobile" as const } : {}),
          source: "requested" as const,
        }));
        return { ok: true, mode: "condition", flows };
      }
      if (mode === "clarify" || (!mode && data.automatable === false)) {
        const question = typeof data.question === "string" && data.question.trim()
          ? data.question.trim().slice(0, 300)
          : "无法把这条反馈转成可自动核对的条件，请补充更具体的现象或期望（例如哪个区域、点哪个按钮、应该显示什么）";
        if (input.allowClarify === false) {
          retryReason = `本次禁止追问用户：${question.slice(0, 80)}`;
          retryMode = "direct";
          break;
        }
        if (attempt < maxAttempts - 1 && avoidableQuestion(question)) {
          retryReason = `不要追问设备/视口或具体条目：${question.slice(0, 80)}`;
          retryMode = "condition";
          break;
        }
        if (attempt < maxAttempts - 1 && visualUnverifiable(question)) {
          retryReason = `这是具体的视觉/样式反馈，无法写成条件时请返回 mode:"direct"，不要追问用户：${question.slice(0, 80)}`;
          retryMode = "direct";
          break;
        }
        if (visualUnverifiable(question)) return directFallback();
        return { ok: false, mode: "clarify", question };
      }
    }
    lastError = retryReason || lastError || "输出不是合法的 JSON 条件";
    if (attempt < maxAttempts - 1) {
      const correction = retryReason
        ? retryMode === "direct"
          ? `${retryReason}。请只输出合法 JSON：能客观核对返回 mode:"condition" + flows；具体的视觉/样式/文案修改返回 mode:"direct" + summary；不要再追问用户。`
          : `${retryReason}。反馈描述的是页面可核对的客观现象，HTML 中有对应元素；请不要再向用户提问设备或具体条目，直接按 HTML 中所有同类元素写出 mode:"condition" + flows（可按规则使用 viewport mobile），确实无法核对时再返回 mode:"direct"。`
        : `输出不合格：${lastError}。请只输出一个合法 JSON 对象（mode:"condition" + flows，或 mode:"direct" + summary，或确实信息不足时 mode:"clarify" + 一个具体问题），不要输出解释或代码块标记。`;
      messages.push(
        { role: "assistant", content: raw.slice(0, 2000) },
        { role: "user", content: correction },
      );
    }
  }
  if (gotOutput) return directFallback();
  return { ok: false, mode: "error", error: lastError || "反馈条件编译失败" };
}
