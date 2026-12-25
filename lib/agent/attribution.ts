import type { PlanStep } from "./plan";

export type ProblemCode =
  | "truncated" // 输出超长被截断
  | "no-html" // 没有输出完整的 HTML 文档
  | "too-large" | "syntax" // 文件过大
  | "external-resource" // 引用了外部资源
  | "browser-storage" // 使用了浏览器存储
  | "dead-link" // a 标签内链指向不存在的页面
  | "placeholder-script" // 脚本为空/只有占位注释，没有可执行代码
  | "duplicate-id" // 页面存在重复 id
  | "spec-missing" // 缺少页面实现规格要求的控件 id / 数据键
  | "patch-failed"; // 模型未输出可应用的补丁（不走校验，直接回退）

export type Problem = { code: ProblemCode; text: string };

// 每个问题代码 → 计划步骤文本（标题+验收标准）的归属关键词。
// 空列表表示该问题无法归属到单一步骤，只能整体重试。
const RULES: Record<ProblemCode, string[]> = {
  truncated: [],
  "no-html": [],
  "too-large": [],
  "external-resource": ["图片", "图标", "字体", "图表", "素材", "资源", "样式", "页面", "界面", "商品", "内容"],
  "browser-storage": ["存储", "保存", "记录", "数据", "持久化", "本地"],
  "dead-link": ["导航", "链接", "页面", "入口", "菜单", "栏目"],
  "placeholder-script": [], // 整份文档级问题（脚本为空/占位注释），归属不到单一步骤
  "duplicate-id": [], // 整份文档级问题
  "spec-missing": [], // 规格契约是页面级问题，走整体重试并列出缺失项
  "patch-failed": [],
  syntax: [],
};

// 把校验问题归属到某个计划步骤；归属不到返回 null（走整体重试）
export function attributeProblems(problems: Problem[], plan?: PlanStep[]): number | null {
  if (!plan?.length) return null;
  for (const problem of problems) {
    const keywords = RULES[problem.code];
    if (!keywords?.length) return null;
    const index = plan.findIndex((step) => {
      const text = `${step.title}${step.criteria ?? ""}`;
      return keywords.some((k) => text.includes(k));
    });
    if (index >= 0) return index;
  }
  return null;
}
