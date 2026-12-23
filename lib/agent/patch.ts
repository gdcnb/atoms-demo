// SEARCH/REPLACE 补丁解析与应用（Aider 风格块格式），纯函数、零依赖。
// 应用失败返回 null，由上层决定回退策略（定向全量重试）。

// 步骤进度标记（<!--STEP:n--> / <!--STEP:DONE-->）是生成时的临时协议，存储前移除
export function stripStepMarkers(html: string) {
  return html.replace(/<!--\s*STEP:\s*(DONE|\d+)\s*-->/gi, "");
}

export function parsePatchBlocks(text: string): { search: string; replace: string }[] {
  const body = text.replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/, "");
  const blocks: { search: string; replace: string }[] = [];
  const re = /<<<<<<<\s*SEARCH\s*\r?\n([\s\S]*?)\r?\n?=======\r?\n([\s\S]*?)\r?\n?>>>>>>>\s*REPLACE/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const search = m[1].replace(/\r\n/g, "\n").trimEnd();
    const replace = m[2].replace(/\r\n/g, "\n").trimEnd();
    if (search) blocks.push({ search, replace });
  }
  return blocks;
}

// 应用一个块：先精确匹配，再做空白容差匹配（短片段容差太宽，只做精确）
function applyBlock(html: string, search: string, replace: string): string | null {
  const index = html.indexOf(search);
  if (index >= 0) return html.slice(0, index) + replace + html.slice(index + search.length);
  if (search.length >= 16) {
    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    try {
      const match = new RegExp(escaped, "g").exec(html);
      if (match) return html.slice(0, match.index) + replace + html.slice(match.index + match[0].length);
    } catch {}
  }
  return null;
}

export function applyPatch(html: string, patchText: string): string | null {
  const blocks = parsePatchBlocks(patchText);
  if (!blocks.length) return null;
  let result = html.replace(/\r\n/g, "\n");
  for (const block of blocks) {
    const next = applyBlock(result, block.search, block.replace);
    if (next === null) return null; // 任一块失败即整单失败
    result = next;
  }
  return result === html ? null : result;
}

// 生成校验失败后的定向修复补丁、修改流的首选补丁共用同一套块格式；
// 上下文差异（问题清单 vs 修改要求）由各自的用户消息携带
export const PATCH_SYSTEM = `你是网页应用工程师。对现有单文件应用做最小修改，输出 SEARCH/REPLACE 补丁。
规则：
1. 只输出补丁块，不要解释、不要代码块标记、不要输出完整 HTML。
2. 每个补丁块格式：
<<<<<<< SEARCH
（需要被替换的原文，逐字复制自现有应用）
=======
（替换后的新内容）
>>>>>>> REPLACE
3. 可以包含多个块；只改与要求相关的最小范围；保留原有功能、界面和数据键，兼容旧数据格式，不能丢用户数据。`;
