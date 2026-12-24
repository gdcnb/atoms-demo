import { Script } from "node:vm";
import type { Problem } from "./attribution";

// 静态校验：返回结构化问题清单（含归属所需的 code）
export function findProblems(html: string, finishReason: string): Problem[] {
  if (finishReason === "length") return [{ code: "truncated", text: "输出超长被截断，请精简实现" }];
  if (!html) return [{ code: "no-html", text: "没有输出完整的 HTML 文档" }];
  const problems: Problem[] = [];
  if (html.length > 200_000) problems.push({ code: "too-large", text: "文件过大" });
  if (/<(script|link|img|iframe|source|audio|video)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i.test(html)
    || /(url\(|@import)\s*["']?(https?:)?\/\//i.test(html)) problems.push({ code: "external-resource", text: "引用了外部资源" });
  if (/\b(localStorage|sessionStorage|indexedDB)\b/.test(html)) problems.push({ code: "browser-storage", text: "使用了浏览器存储，应改用 window.appStorage" });

  // 单文件应用没有多页面：a 标签的 href 指向站内路径时是必然的死链。
  // 允许：# 锚点、外部链接（http(s)、协议相对）、mailto/tel、javascript:（视为 JS 处理）；
  // 拦截：相对路径（如 /about.html、./x、x.html）与空 href
  const deadLinks: string[] = [];
  const linkRe = /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["']?[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html))) {
    const v = (m[1] ?? "").trim();
    const ok = v && (
      v.startsWith("#")
      || /^(https?:)?\/\//i.test(v)
      || /^(mailto:|tel:|javascript:)/i.test(v)
    );
    if (!ok && !deadLinks.includes(v)) deadLinks.push(v);
  }
  if (deadLinks.length) {
    problems.push({
      code: "dead-link",
      text: `有内链指向不存在的页面（${deadLinks.slice(0, 3).map((v) => `「${v || "空 href"}」`).join("、")}${deadLinks.length > 3 ? " 等" : ""}），单文件应用请改用页内锚点、视图切换或按钮`,
    });
  }
  // 只编译不执行，拦下顶层 await、重复声明等会让整段脚本失效的语法错误；
  // 同时拦截空脚本/只有占位注释的脚本（页面会一直 loading 或按钮完全没反应）
  let placeholderScript = false;
  for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const type = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (type && !/javascript/i.test(type)) continue;
    const trimmed = code.trim();
    const executable = trimmed
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1")
      .trim();
    const placeholder = /(后续.{0,8}(省略|分步|注释)|此处省略|省略.{0,4}(代码|实现)|代码待补充|待实现|TODO\s*[:：]|rest of (the )?(code|implementation)|implementation omitted|\.\.\.\s*(略|省略))/i.test(code);
    if (placeholder || !executable) {
      placeholderScript = true;
    }
    try { new Script(code); } catch (e) {
      problems.push({ code: "syntax", text: `脚本语法错误：${(e as Error).message}` });
    }
  }
  if (placeholderScript) {
    problems.push({ code: "placeholder-script", text: "脚本为空、只有注释或包含占位省略（缺少完整可执行代码）" });
  }
  return problems;
}
