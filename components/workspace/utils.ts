export function cn(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

export function parsePlanText(text: string) {
  return text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

export function formatTime(ts: number | string | null | undefined) {
  if (!ts) return "";
  const d = new Date(Number(ts));
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function formatRelative(ts: number | string | null | undefined) {
  if (!ts) return "";
  const diff = Date.now() - Number(ts);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return formatTime(ts);
}

export const KIND_LABEL: Record<string, string> = {
  plan: "规划步骤",
  generate: "生成应用",
  modify: "修改应用",
  fix: "修复报错",
};

export const RUNNING_LABEL: Record<string, string> = {
  plan: "正在规划步骤",
  generate: "正在生成应用",
  modify: "正在修改应用",
  fix: "正在修复报错",
};

export const EXAMPLES = [
  "做一个记账应用，可以添加、删除支出并统计总额",
  "做一个番茄钟，带任务清单",
  "做一个习惯打卡工具，按天记录",
  "做一个待办清单，可以勾选完成和按状态筛选",
  "做一个体重记录工具，记录每天体重并显示变化",
];
