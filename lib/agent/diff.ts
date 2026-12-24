// 给模型看的紧凑改动摘要：只保留有变化的行，按字符预算截断，不把完整历史 HTML 塞进上下文
export function summarizeDiff(baseHtml: string, nextHtml: string, maxChars = 1200): string {
  if (baseHtml === nextHtml) return "无改动";
  const baseLines = baseHtml.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const nextLines = nextHtml.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const baseSet = new Set(baseLines);
  const nextSet = new Set(nextLines);
  const removed: string[] = [];
  const added: string[] = [];
  for (const line of baseLines) {
    if (!nextSet.has(line) && !removed.includes(line)) removed.push(line);
  }
  for (const line of nextLines) {
    if (!baseSet.has(line) && !added.includes(line)) added.push(line);
  }
  const lines: string[] = [];
  const perLine = 180;
  for (const line of removed.slice(0, 12)) lines.push(`- ${line.slice(0, perLine)}`);
  for (const line of added.slice(0, 12)) lines.push(`+ ${line.slice(0, perLine)}`);
  if (removed.length > 12) lines.push(`…还有 ${removed.length - 12} 行被删除/替换`);
  if (added.length > 12) lines.push(`…还有 ${added.length - 12} 行新增/替换`);
  const text = lines.join("\n") || "有格式变化但没有新增/删除行";
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…改动摘要已截断` : text;
}
