# 设计

## 目标
让用户看得见过程、控得住结果、改坏了能退回。
核心演示：在生成的应用里记数据 → 让 AI 改版 → 数据还在 → 一键回滚。

## 范围
做：示例提示词与预置项目（每位访客一份副本）、计划确认（仅新建时）、步骤展示、停止、对话修改、版本回滚、应用数据持久化、一键修复、限流。
不做：注册、多文件工程、多模型对比、分享链接、Remix。

## 架构
浏览器（工作台 + 沙箱 iframe，两者用 postMessage 通信）→ HTTPS/SSE → Caddy → Next.js（PM2 单进程）→ SQLite、OpenAI 兼容模型接口（国内模型）。

## 目录
- `app/page.tsx` + `components/Workspace.tsx` 工作台外壳与状态（当前项目 ID 记在地址栏 `#` 后）；`app/api/` 接口
- `components/workspace/` 工作台组件：Sidebar、HomeWelcome、Thread、PlanCard、RunBlock、Composer、PreviewPane、PublishControl、VersionSwitcher、turns.ts（从 messages/runs/versions 还原对话轮次）、useAppBridge.ts（预览/公开页共用桥接）
- UI 使用 Ant Design X（Bubble、ThoughtChain、Conversations、Sender、Welcome、Prompts）+ antd + lucide-react，布局和预览画布用 Tailwind 4
- 多版本展示：预览工具栏横向版本条最多显示最近 3 个版本，正在查看的早期版本固定显示在最前（替换最早的一个最近版本），「更多」按钮紧跟最近版本之后；版本总数 > 3 时提供「更多」历史面板（搜索版本号/摘要、倒序滚动列表、当前/已发布/正在查看标记）；对话线程中当前版本卡片保持完整，历史版本卡片使用紧凑行（查看/回滚），避免版本多时对话被淹没
- `lib/preview.ts` 预览注入（CSP + `appStorage` postMessage 桥接脚本）；`lib/bridge.ts` 服务端项目数据读写
- `lib/` db、auth、projects、llm、agent/（plan、generate、attribution、patch）、bridge、limit
- `seeds/` 预置项目
- 工作台采用三栏布局（项目导航 / 对话线程 / 预览画布），左侧栏可折叠为图标栏（状态存 localStorage）并把空间让给对话与预览，移动端「对话 / 预览」切换；执行步骤持久化到 `runs.steps`，`GET /api/projects/:id` 返回 runs 与版本元数据，刷新后可还原计划、执行过程、版本产物卡片

## 数据模型
表结构以 `lib/db.ts` 为准。

## 接口
- GET/POST `/api/projects`，GET `/api/projects/:id`（含 publication 元数据）
- POST `/api/projects/:id/runs`：plan/generate/modify/fix，返回 SSE（事件 run、step、delta、version、plan、error、done）
- POST `/api/runs/:id/cancel`
- POST `/api/projects/:id/rollback`
- GET/PUT `/api/projects/:id/data`
- POST/DELETE `/api/projects/:id/publish`：显式发布当前/指定版本快照、取消发布（保留 slug 以便重新发布复用）
- GET `/api/apps/:slug`：公开应用已发布版本（标题/HTML/版本号），未发布或取消发布返回 404
- GET/PUT `/api/apps/:slug/data`：公开应用数据；owner_id Cookie 匹配所有者时读写 `app_data`，否则按 `app_visitor_id` 匿名 Cookie 读写 `app_visitor_data`
所有接口按 Cookie 里的 `owner_id` 校验归属（公开应用接口按发布状态 + 所有者/访客身份校验）。

## 发布与公开访问
- 发布是显式版本快照：`publications` 表记录 `project_id / slug / version_id / published_at / updated_at`；修改、修复、回滚不会自动上线，需重新发布；取消发布保留记录并把 `updated_at` 置 0，重新发布复用原 slug
- 公开页 `/a/:slug` 仍是 Next.js 壳页面，内部用与预览相同的 sandbox iframe（无 `allow-same-origin`、注入 CSP 与 `appStorage` 桥接）承载已发布 HTML，不把生成 HTML 直接作为主站同源顶层文档返回
- 公开页标 `noindex`；隐藏 slug 为 10 位随机 Base62；未知/已取消发布返回友好提示页
- 应用数据跟项目走：所有者打开公开页看到 `app_data`（与工作台预览一致）；其他访客按 `app_visitor_id` 隔离到 `app_visitor_data`，复用 32KB/键长度/最多 100 项限制

## 智能体流程
- 新项目：需求 → 规划 3–5 条（每条「标题｜验收标准」）→ 用户确认或编辑 → 流式生成 → 校验 → 存版本
- 修改（补丁优先阶梯）：修改要求 + 当前 HTML + 最近对话 → 最小补丁（SEARCH/REPLACE）→ 应用后校验，通过即存版本；补丁不可用或校验不过 → 回退全量重写
- 修复：报错 + 当前 HTML + 计划 + 最近几条消息 → 完整 HTML → 校验 → 存版本
- 校验：结构完整、未被长度截断、大小在上限内、无外部链接、未使用浏览器存储、无指向站内路径的死链（`#` 锚点、外链、mailto/tel/javascript: 放行）
- 生成的重试阶梯：问题归属到计划步骤（关键词规则表，归属不到走整体）→ 最小补丁重试（SEARCH/REPLACE 模糊应用，任一块失败即整单失败）→ 回退定向全量重试 → 仍失败报错（含步骤名）并保留当前版本；每次调用前检查停止信号并计限流额度
- 步骤进度：生成提示词约定每完成一步输出 `<!--STEP:n-->` 注释，流中增量解析为 `step_progress` 事件；存储前移除标记；模型漏标时优雅降级（只影响展示精细度）。`runs.steps` 存计划步骤对象（title/criteria/status），失败与停止时每步状态持久化，刷新可还原
- 停止用 AbortController；进程重启后由 `instrumentation.ts` 把遗留的 running 记录标记为失败

## 生成提示词硬约束
1. 只输出一个完整 HTML，CSS/JS 内联，不引用外部资源
2. 数据只用 `await window.appStorage.get(key)` / `set(key, value)`，禁用 localStorage
3. 修改时沿用原数据键并兼容旧数据
4. 适配手机屏幕，处理空状态
5. 首次生成时每完成一个计划步骤输出一行 `<!--STEP:n-->` 进度标记（存储前移除，漏标不影响校验）
6. 单文件应用没有多页面：`<a>` 的 href 禁止指向站内路径（如 `/about.html`），页面切换用视图切换或页内锚点；占位交互用按钮；外链才用 `href="https://…" target="_blank" rel="noopener noreferrer"`

## 预览与安全
- `srcdoc` + `sandbox="allow-scripts allow-forms allow-modals"`
- 渲染时注入数据桥接、错误捕获脚本和 CSP（禁止外部请求）
- 父页面校验 `event.source`；项目 ID 取自父页面；限制单条数据大小
- 捕获到报错时显示“一键修复”

## 限流
每访客每天 20 次模型调用，每 IP 40 次，全站 200 次；同一访客同时 1 个任务；输入最长 2000 字。
IP 取自反向代理的 `X-Forwarded-For`。调用前先写 `usage_log`（重试也计），返回后补 token 和耗时。
