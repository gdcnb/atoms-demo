import { Script } from "node:vm";
import type { Problem } from "./attribution";
import type { GenerationSpec } from "./specFormat";

export type ValidateOptions = { spec?: GenerationSpec | null };

// 占位省略写法只在注释里识别：普通代码里的对象键（如看板列 { todo: ... }）。
// 字符串字面量、界面文案都不算占位。
const PLACEHOLDER_RE = /(后续.{0,8}(省略|分步|注释)|此处省略|省略.{0,4}(代码|实现)|代码待补充|待实现|TODO\s*[:：]|rest of (the )?(code|implementation)|implementation omitted|\.\.\.\s*(略|省略))/i;

// 轻量扫描脚本：分离注释与可执行代码（跳过字符串/模板字面量），
// 避免把 `{ todo: '待办' }` 这类正常代码误判为占位。
function scanScript(code: string): { hasExecutable: boolean; comments: string[] } {
  const comments: string[] = [];
  let hasExecutable = false;
  let i = 0;
  const n = code.length;
  let commentStart = -1;
  let lineComment = false;
  let prevChar = "";
  let prevWord = "";
  const flush = (end: number) => {
    const text = code.slice(commentStart, end);
    if (text.trim()) comments.push(text);
    commentStart = -1;
  };
  const regexAllowed = () =>
    prevChar === ""
    || /[(,=:[!&|?{};+\-*%^~<>]/.test(prevChar)
    || /^(return|typeof|instanceof|in|of|case|delete|void|throw|new|yield|await)$/.test(prevWord);
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    if (lineComment) {
      if (ch === "\n" || ch === "\r") {
        flush(i);
        lineComment = false;
      }
      i++;
      continue;
    }
    if (commentStart >= 0) {
      if (ch === "*" && next === "/") {
        flush(i + 2);
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      commentStart = i;
      lineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      commentStart = i;
      i += 2;
      continue;
    }
    // 经典脚本中的 HTML 注释（<!-- ...）按行注释处理，避免步骤标记被当成可执行代码
    if (ch === "<" && code.startsWith("<!--", i)) {
      commentStart = i;
      lineComment = true;
      i += 4;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      hasExecutable = true;
      const quote = ch;
      i++;
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      prevChar = quote;
      prevWord = "";
      continue;
    }
    if (ch === "/" && regexAllowed()) {
      // 正则字面量：跳过内部内容，避免把 /https?:\/\// 末尾的 // 当成行注释
      hasExecutable = true;
      i++;
      let inClass = false;
      while (i < n) {
        const c = code[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          i++;
          break;
        } else if (c === "\n" || c === "\r") {
          break;
        }
        i++;
      }
      while (i < n && /[a-z]/i.test(code[i])) i++;
      prevChar = "/";
      prevWord = "";
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      prevWord = code.slice(i, j);
      prevChar = code[j - 1];
      hasExecutable = true;
      i = j;
      continue;
    }
    hasExecutable = true;
    prevChar = ch;
    prevWord = "";
    i++;
  }
  if (lineComment || commentStart >= 0) flush(n);
  return { hasExecutable, comments };
}

function commentSnippet(comment: string, index: number, length: number) {
  const raw = comment
    .slice(Math.max(0, index - 16), Math.min(comment.length, index + length + 16))
    .replace(/\s+/g, " ")
    .trim();
  return raw.length > 64 ? `${raw.slice(0, 63)}…` : raw;
}

// 静态校验：返回结构化问题清单（含归属所需的 code）
export function findProblems(html: string, finishReason: string, options: ValidateOptions = {}): Problem[] {
  if (finishReason === "length") return [{ code: "truncated", text: "输出超长被截断，请精简实现" }];
  if (!html) return [{ code: "no-html", text: "没有输出完整的 HTML 文档" }];
  const problems: Problem[] = [];
  if (html.length > 200_000) problems.push({ code: "too-large", text: "文件过大" });
  const idCounts = new Map<string, number>();
  for (const match of html.matchAll(/(?:^|[\s<])id\s*=\s*["']([^"']+)["']/gi)) {
    const id = match[1];
    if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  const duplicateIds = [...idCounts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
  if (duplicateIds.length) {
    problems.push({
      code: "duplicate-id",
      text: `页面存在重复的 id（${duplicateIds.slice(0, 3).map((id) => `#${id}`).join("、")}${duplicateIds.length > 3 ? " 等" : ""}），每个 id 必须唯一`,
    });
  }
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
  let placeholderComment = "";
  let emptyScript = false;
  for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const type = attrs.match(/\btype\s*=\s*["']?([^"'\s>]+)/i)?.[1];
    if (type && !/javascript/i.test(type)) continue;
    const scanned = scanScript(code);
    for (const comment of scanned.comments) {
      const match = PLACEHOLDER_RE.exec(comment);
      if (match && !placeholderComment) {
        placeholderComment = commentSnippet(comment, match.index, match[0].length);
      }
    }
    if (!scanned.hasExecutable) emptyScript = true;
    try { new Script(code); } catch (e) {
      problems.push({ code: "syntax", text: `脚本语法错误：${(e as Error).message}` });
    }
  }
  if (placeholderComment) {
    problems.push({
      code: "placeholder-script",
      text: `脚本中有占位省略注释（${placeholderComment}），缺少完整可执行代码`,
    });
  } else if (emptyScript) {
    problems.push({ code: "placeholder-script", text: "脚本为空或只有注释，缺少可执行代码" });
  }
  if (options.spec) problems.push(...missingSpecProblems(html, options.spec));
  return problems;
}

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 规格契约检查：只检查客观可判定的控件 id 与数据键，避免误伤文案/交互等主观项
export function missingSpecProblems(html: string, spec: GenerationSpec): Problem[] {
  const missingControls: string[] = [];
  for (const control of spec.controls) {
    const id = escapeRe(control.id);
    const re = new RegExp(`(?:^|[\\s<])id\\s*=\\s*["']${id}["']|\\.id\\s*=\\s*["']${id}["']|getElementById\\(\\s*["']${id}["']|querySelector\\(\\s*["']#${id}["']`);
    if (!re.test(html)) missingControls.push(`「${control.label || control.id}」(#${control.id})`);
  }
  const missingKeys: string[] = [];
  for (const item of spec.data) {
    const key = escapeRe(item.key);
    const re = new RegExp(`["'\`]${key}["'\`]`);
    if (!re.test(html)) missingKeys.push(`「${item.key}」`);
  }
  const problems: Problem[] = [];
  if (missingControls.length) {
    problems.push({
      code: "spec-missing",
      text: `缺少页面规格要求的控件：${missingControls.slice(0, 6).join("、")}，请补全对应控件并保持 id 一致`,
    });
  }
  if (missingKeys.length) {
    problems.push({
      code: "spec-missing",
      text: `缺少页面规格要求的数据键：${missingKeys.slice(0, 6).join("、")}，请用这些 key 读写 window.appStorage`,
    });
  }
  return problems;
}
