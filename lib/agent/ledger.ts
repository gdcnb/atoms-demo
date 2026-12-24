// 尝试账本的字符预算截断（保留最近摘要开头，超出时标记截断）
export function clipAttemptLedger(text: string, maxChars = 6000): string {
  const limit = Math.max(1, maxChars);
  return text.length > limit ? `${text.slice(0, limit)}\n…更早的尝试摘要已截断` : text;
}
