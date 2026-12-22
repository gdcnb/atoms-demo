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
- `components/workspace/` 工作台组件：Sidebar、HomeWelcome、Thread、PlanCard、RunBlock、Composer、PreviewPane、turns.ts（从 messages/runs/versions 还原对话轮次）
- UI 使用 Ant Design X（Bubble、ThoughtChain、Conversations、Sender、Welcome、Prompts）+ antd + lucide-react，布局和预览画布用 Tailwind 4
- `lib/preview.ts` 预览注入（CSP + `appStorage` postMessage 桥接脚本）；`lib/bridge.ts` 服务端项目数据读写
- `lib/` db、auth、projects、llm、agent/（plan、generate、fix、prompts）、bridge、limit
- `seeds/` 预置项目
- 工作台采用三栏布局（项目导航 / 对话线程 / 预览画布），左侧栏可折叠为图标栏（状态存 localStorage）并把空间让给对话与预览，移动端「对话 / 预览」切换；执行步骤持久化到 `runs.steps`，`GET /api/projects/:id` 返回 runs 与版本元数据，刷新后可还原计划、执行过程、版本产物卡片

## 数据模型
表结构以 `lib/db.ts` 为准。

## 接口
- GET/POST `/api/projects`，GET `/api/projects/:id`（已实现）
- POST `/api/projects/:id/runs`：plan/generate/modify/fix，返回 SSE（事件 run、step、delta、version、plan、error、done）
- POST `/api/runs/:id/cancel`
- POST `/api/projects/:id/rollback`
- GET/PUT `/api/projects/:id/data`
所有接口按 Cookie 里的 `owner_id` 校验归属。

## 智能体流程
- 新项目：需求 → 规划 3–5 条 → 用户确认或编辑 → 生成 → 校验 → 存版本
- 修改/修复：指令或报错 + 当前 HTML + 计划 + 最近几条消息 → 完整 HTML → 校验 → 存版本
- 校验：结构完整、未被长度截断、大小在上限内、无外部链接。不通过则带问题清单重试 1 次；仍失败或停止时保留当前版本
- 停止用 AbortController；进程重启后由 `instrumentation.ts` 把遗留的 running 记录标记为失败

## 生成提示词硬约束
1. 只输出一个完整 HTML，CSS/JS 内联，不引用外部资源
2. 数据只用 `await window.appStorage.get(key)` / `set(key, value)`，禁用 localStorage
3. 修改时沿用原数据键并兼容旧数据
4. 适配手机屏幕，处理空状态

## 预览与安全
- `srcdoc` + `sandbox="allow-scripts allow-forms allow-modals"`
- 渲染时注入数据桥接、错误捕获脚本和 CSP（禁止外部请求）
- 父页面校验 `event.source`；项目 ID 取自父页面；限制单条数据大小
- 捕获到报错时显示“一键修复”

## 限流
每访客每天 20 次模型调用，每 IP 40 次，全站 200 次；同一访客同时 1 个任务；输入最长 2000 字。
IP 取自反向代理的 `X-Forwarded-For`。调用前先写 `usage_log`（重试也计），返回后补 token 和耗时。
