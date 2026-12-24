// 从模型输出开头解析「根因：…」「依据：…」诊断；缺失时返回空串（不阻断校验）
export function extractDiagnosis(text: string): string {
  const head = text.replace(/\r/g, "").slice(0, 3000);
  const pair = head.match(/(?:^|\n)\s*(?:根因|原因假设|假设)\s*[:：]\s*([^\n]{1,300})(?:\n|\s)*(?:依据|证据)\s*[:：]\s*([^\n]{1,400})/);
  if (pair) return `根因：${pair[1].trim()}；依据：${pair[2].trim()}`.slice(0, 900);
  const lines = head.split("\n").map((line) => line.trim())
    .filter((line) => /^(根因|依据|原因假设|证据|假设|改法)[:：]/.test(line)).slice(0, 5);
  return lines.join("；").slice(0, 900);
}
