import { streamChat, type ChatMessage } from "../llm";
import { recordUsage, reserveCall } from "../limit";

const RULES = `1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾，不要解释，不要代码块标记。
2. CSS 和 JS 全部内联，不引用任何外部脚本、样式、字体或图片。
3. 需要保存数据时，只用 await window.appStorage.get(key) 和 await window.appStorage.set(key, value)；禁止使用 localStorage、sessionStorage、IndexedDB。
4. 不用 alert 代替界面反馈；适配手机屏幕；处理空状态。`;

const GENERATE_SYSTEM = `你是网页应用工程师。根据需求和实现步骤生成一个可直接运行的单文件应用。
${RULES}
5. 功能要能真正操作，控制在 600 行以内。`;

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

export function findProblems(html: string, finishReason: string) {
  if (finishReason === "length") return ["输出超长被截断，请精简实现"];
  if (!html) return ["没有输出完整的 HTML 文档"];
  const problems: string[] = [];
  if (html.length > 200_000) problems.push("文件过大");
  if (/<(script|link|img|iframe|source|audio|video)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html)
    || /(url\(|@import)\s*["']?(https?:)?\/\//i.test(html)) problems.push("引用了外部资源");
  if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(html)) problems.push("使用了浏览器存储，应改用 window.appStorage");
  return problems;
}

type Emit = (event: string, data: object) => void;

// 调模型 → 校验 → 不通过带问题重试 1 次
async function produce(
  messages: ChatMessage[],
  input: { ownerId: string; ip: string; runId: string; action: string; signal?: AbortSignal },
  emit: Emit,
) {
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (input.signal?.aborted) throw new Error("已停止生成");
    const usageId = reserveCall(input.ownerId, input.ip, input.runId);
    emit("step", { text: attempt ? `发现问题：${problems.join("；")}。自动重试` : input.action });
    const started = Date.now();
    const out = await streamChat(messages, (text) => emit("delta", { length: text.length }), input.signal);
    recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started);
    if (input.signal?.aborted) throw new Error("已停止生成");
    emit("step", { text: "检查生成结果" });
    const html = extractHtml(out.text);
    problems = findProblems(html, out.finishReason);
    if (!problems.length) return html;
    messages.push({ role: "assistant", content: out.text }, { role: "user", content: `请修正后重新输出完整 HTML：${problems.join("；")}` });
  }
  throw new Error(`生成结果未通过检查：${problems.join("；")}`);
}

export function generate(
  input: { prompt: string; plan?: string[]; ownerId: string; ip: string; runId: string; signal?: AbortSignal },
  emit: Emit,
) {
  const plan = input.plan?.length ? `\n\n请按以下步骤实现：\n${input.plan.map((s, i) => `${i + 1}. ${s}`).join("\n")}` : "";
  const messages: ChatMessage[] = [{ role: "system", content: GENERATE_SYSTEM }, { role: "user", content: input.prompt + plan }];
  return produce(messages, { ...input, action: "正在按计划生成代码" }, emit);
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
