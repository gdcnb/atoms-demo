import { streamChat, type ChatMessage } from "../llm";
import { recordUsage, reserveCall } from "../limit";

const SYSTEM = `你是网页应用工程师。根据需求生成一个可直接运行的单文件应用。
1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾，不要解释，不要代码块标记。
2. CSS 和 JS 全部内联，不引用任何外部脚本、样式、字体或图片。
3. 需要保存数据时，只用 await window.appStorage.get(key) 和 await window.appStorage.set(key, value)；禁止使用 localStorage、sessionStorage、IndexedDB。
4. 不用 alert 代替界面反馈；适配手机屏幕；处理空状态。
5. 功能要能真正操作，控制在 600 行以内。`;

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

export async function generate(input: { prompt: string; ownerId: string; ip: string; runId: string }, emit: Emit) {
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM }, { role: "user", content: input.prompt }];
  let problems: string[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const usageId = reserveCall(input.ownerId, input.ip, input.runId);
    emit("step", { text: attempt ? `发现问题：${problems.join("；")}。自动重试` : "正在生成代码" });
    const started = Date.now();
    const out = await streamChat(messages, (text) => emit("delta", { length: text.length }));
    recordUsage(usageId, out.promptTokens, out.completionTokens, Date.now() - started);
    emit("step", { text: "检查生成结果" });
    const html = extractHtml(out.text);
    problems = findProblems(html, out.finishReason);
    if (!problems.length) return html;
    messages.push({ role: "assistant", content: out.text }, { role: "user", content: `请修正后重新输出完整 HTML：${problems.join("；")}` });
  }
  throw new Error(`生成结果未通过检查：${problems.join("；")}`);
}
