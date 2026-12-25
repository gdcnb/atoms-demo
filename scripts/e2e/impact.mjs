// 改动路径 → e2e 脚本的映射（--changed 用）。
// 规则保持粗粒度：命中就运行对应脚本的全部场景，未命中或公共核心一律全量，避免漏测。

export const ALL_SCRIPTS = ["flows", "steps", "features", "verify", "publish", "versions", "a11y", "phase2"];

// scripts 为 null 表示全量
const RULES = [
  { re: /^seeds\//, scripts: ["features"], note: "预置项目" },
  { re: /^lib\/verify\//, scripts: ["verify", "phase2"], note: "自动验收引擎" },
  { re: /^lib\/agent\/acceptance\.ts$/, scripts: ["verify", "phase2", "steps"], note: "验收流程编译/修正" },
  { re: /^lib\/agent\/(context|ledger|diagnosis|diff)\.ts$/, scripts: ["verify", "phase2"], note: "修复诊断/尝试账本" },
  { re: /^lib\/agent\/(generate|plan|patch|validate|attribution|spec|specFormat|designBase)\.ts$/, scripts: ["flows", "steps", "features", "verify", "phase2"], note: "生成/补丁/校验/规格/设计基座" },
  { re: /^lib\/(preview|bridge|seeds)\.ts$|^components\/workspace\/useAppBridge\.ts$/, scripts: ["flows", "features", "publish"], note: "预览/数据桥接/预置数据" },
  { re: /^lib\/publications\.ts$|^components\/workspace\/PublishControl\.tsx$|^components\/published\/|^app\/api\/projects\/\[id\]\/publish\/|^app\/api\/apps\/|^app\/a\//, scripts: ["publish", "versions"], note: "发布与公开页" },
  { re: /^components\/workspace\/VersionSwitcher\.tsx$|^app\/api\/projects\/\[id\]\/rollback\/|^components\/workspace\/turns\.ts$/, scripts: ["versions", "flows"], note: "版本展示/回滚" },
  { re: /^components\/workspace\/(VerificationPanel|CandidatePreviewDialog|CheckVisual)\.tsx$/, scripts: ["verify", "phase2", "a11y"], note: "验收面板/问题现场" },
  { re: /^components\/workspace\/(Sidebar|HomeWelcome)\.tsx$/, scripts: ["features", "a11y"], note: "侧栏/首页" },
  { re: /^components\/workspace\/Composer\.tsx$/, scripts: ["flows", "verify", "phase2", "a11y"], note: "输入区" },
  { re: /^components\/workspace\/PlanCard\.tsx$/, scripts: ["flows", "steps", "a11y"], note: "计划卡" },
  { re: /^components\/workspace\/(Thread|RunBlock)\.tsx$/, scripts: ["flows", "steps", "verify", "phase2", "a11y"], note: "对话线程" },
  { re: /^components\/workspace\/PreviewPane\.tsx$/, scripts: ["flows", "features", "verify", "versions", "publish", "phase2"], note: "预览画布" },
  { re: /^components\/workspace\/useCloseOnWindowBlur\.ts$/, scripts: ["publish", "versions"], note: "弹层关闭" },
  { re: /^app\/api\/projects\/\[id\]\/data\/route\.ts$/, scripts: ["flows", "features", "publish"], note: "项目数据接口" },
  { re: /^app\/api\/projects\/\[id\]\/(feedback-conditions|draft\/discard)\/route\.ts$|^app\/api\/runs\/\[id\]\/condition\/route\.ts$/, scripts: ["phase2"], note: "反馈条件/工作草稿" },
  { re: /^app\/api\/projects\/\[id\]\/versions\/\[versionId\]\/waive\/route\.ts$/, scripts: ["verify"], note: "人工关闭" },
  { re: /^app\/api\/projects\/\[id\]\/errors\/route\.ts$/, scripts: ["features"], note: "运行报错" },
  { re: /^app\/api\/seeds\//, scripts: ["features"], note: "预置项目接口" },
  { re: /^app\/api\/runs\/\[id\]\/(repair|report|reject|candidate|cancel|recover)\/route\.ts$/, scripts: ["verify", "phase2", "steps", "flows"], note: "任务修复/取消/恢复" },
  { re: /^app\/api\/runs\/\[id\]\/accept\/route\.ts$/, scripts: ["flows", "steps", "features", "verify", "publish", "versions", "phase2"], note: "保存版本" },
  { re: /^app\/globals\.css$/, scripts: ["flows", "features", "verify", "versions", "publish", "a11y"], note: "全局样式" },
  // 工作台外壳：改动多为局部 UI/状态管理，全链路有 flows 兜底，其余脚本只跑 smoke；
  // 命中核心状态机/验收链的改动仍由 lib/verify、lib/runs 等公共核心规则兜底为全量
  { re: /^components\/Workspace\.tsx$|^components\/workspace\/types\.ts$/, scripts: ["flows", "verify", "phase2", "a11y"], note: "工作台外壳/类型" },
  // 公共核心、第三方依赖或运行配置：全量
  {
    re: /^lib\/(db|runs|projects|limit|llm|auth)\.ts$|^app\/page\.tsx$|^app\/layout\.tsx$|^app\/providers\.tsx$|^app\/api\/projects\/(?:route\.ts|\[id\]\/route\.ts|\[id\]\/runs\/route\.ts)$|^proxy\.ts$|^instrumentation\.ts$|^next\.config\.ts$|^tsconfig\.json$|^package\.json$|^pnpm-lock\.yaml$|^scripts\/mock-llm\.mjs$/,
    scripts: null,
    note: "公共核心/运行配置",
  },
];

// 不需要跑 e2e 的改动（文档、e2e 脚本自身、单测、bench/eval 等开发脚本）
export function isNoE2eFile(file) {
  if (file.endsWith(".md")) return true;
  if (/^docs\//.test(file)) return true;
  if (/^scripts\/(e2e|eval|bench|git-hooks)\//.test(file)) return true;
  if (/^scripts\/bench/.test(file)) return true;
  if (/^scripts\/test-.*\.mjs$/.test(file)) return true;
  if (/^scripts\/(deploy\.sh|diag\.mjs|verify_pending\.py|install-hooks\.sh)$/.test(file)) return true;
  if (file === ".gitignore" || file === ".env.example") return true;
  return false;
}

// 不需要重新执行 next build 的改动（构建产物只依赖应用源码）
export function isNoBuildFile(file) {
  if (/^scripts\//.test(file)) return true;
  if (file.endsWith(".md") || /^docs\//.test(file)) return true;
  if (file === ".gitignore" || file === ".env.example") return true;
  return false;
}

export function mapChangedFiles(files) {
  const scripts = new Set();
  const matched = [];
  const fullReasons = [];
  for (const file of files) {
    if (isNoE2eFile(file)) continue;
    const rule = RULES.find((item) => item.re.test(file));
    if (!rule) {
      fullReasons.push(`${file}（未配置映射）`);
      continue;
    }
    if (!rule.scripts) {
      fullReasons.push(`${file}（${rule.note}）`);
      continue;
    }
    for (const script of rule.scripts) scripts.add(script);
    matched.push({ file, scripts: rule.scripts, note: rule.note });
  }
  if (fullReasons.length) {
    return { full: true, scripts: [...ALL_SCRIPTS], matched, fullReasons };
  }
  return {
    full: false,
    scripts: ALL_SCRIPTS.filter((script) => scripts.has(script)),
    matched,
    fullReasons,
  };
}
