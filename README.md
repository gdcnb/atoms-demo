# Atoms Demo

AI 应用生成器：输入需求 → 智能体规划并生成单文件 HTML 应用 → 网页内预览、对话修改、版本回滚。无需注册，访客匿名使用。

核心演示链路：**在生成的应用里记数据 → 让 AI 改版 → 数据还在 → 一键回滚。**

## 功能

- 三栏 Agent 工作台：左侧项目导航（可折叠为图标栏并记住状态，给对话和预览留更多空间）、中间对话线程 + 统一输入框、右侧预览画布；移动端切换「对话 / 预览」
- 需求输入：示例需求、预置项目（每位访客一份独立副本）
- 新项目先规划 3–5 条实现步骤，以可编辑检查清单展示，可增删/重新规划后确认生成
- 流式生成：ThoughtChain 执行过程 + 已接收字符数，Composer 内一键停止；刷新后执行步骤仍可还原
- 结果校验：结构完整、未被截断、大小上限、无外部资源、未使用浏览器存储；不通过带问题自动重试 1 次
- 版本管理：每次生成/修改/修复/回滚都产生新版本，旧版本不可变；预览工具栏版本条最多展示最近 3 个版本，更多版本紧跟其后通过「更多」历史面板按版本号/摘要搜索并切换；对话中当前版本卡片保持完整、历史版本卡片紧凑展示；回滚前确认（复制旧版本为新版本且数据保留）
- 对话修改：统一 Composer 提交修改要求，基于当前版本 HTML + 最近对话 + 修改要求生成新版本
- 发布与生产访问：显式发布当前版本为公开链接 `/a/{slug}`；修改/回滚不会自动上线，需重新发布；可取消发布（重新发布复用原 slug）。公开页使用全屏沙箱 iframe（无 `allow-same-origin` + CSP）承载已发布 HTML，不直接暴露生成代码到主站同源
- 应用数据持久化：生成的应用通过 `window.appStorage` 读写数据，数据跟项目走，跨版本、回滚、刷新都保留；公开页里所有者看到自己的预览数据，其他访客按匿名 Cookie 拥有独立数据空间
- 一键修复：预览捕获运行时报错，提交报错信息生成修复版本
- 安全预览：`srcdoc` + sandbox（无 `allow-same-origin`）+ CSP 禁止外部请求；`postMessage` 校验来源
- 限流与用量：每访客每天 20 次模型调用、每 IP 40 次、全站 200 次，同一访客同时 1 个任务；`usage_log` 记录 token 和耗时

## 实现思路

```
浏览器（工作台 + 沙箱 iframe，postMessage 通信）
  → HTTPS / SSE
  → Next.js Route Handlers（单进程）
  → SQLite（node:sqlite）+ OpenAI 兼容模型接口
```

- **新项目**：需求 → 规划 3–5 条步骤 → 用户确认/编辑 → 生成完整 HTML → 校验 → 存版本
- **修改/修复**：指令或报错 + 当前 HTML + 最近几条消息 → 完整 HTML → 校验 → 存版本
- **停止**：每个任务注册 `AbortController`，`POST /api/runs/:id/cancel` 中断模型请求；停止或失败不产生新版本。进程重启时由 `instrumentation.ts` 把遗留的 `running` 任务标记为失败
- **版本与回滚**：`versions` 表只增不改；`projects.current_version_id` 指向当前版本；回滚把旧版本 HTML 复制为新版本并更新指针
- **数据桥接**：预览注入脚本把 `appStorage.get/set` 转成 `postMessage`；父页面校验 `event.source`，项目 ID 取自父页面状态，写入前校验键长度与单条数据大小（32KB，最多 100 项），通过 `PUT /api/projects/:id/data` 存入 `app_data`
- **预置项目**：`seeds/*.html` 是可直接运行的示例应用；`POST /api/seeds/:slug` 为访客创建副本，`seed_copies` 保证同一访客重复打开复用同一份
- **限流**：调用模型前先写 `usage_log` 占额度（重试也计），返回后补 token 和耗时；日界线按北京时间

主要目录：

- `app/page.tsx`、`components/Workspace.tsx`：工作台外壳与状态（当前项目 ID 记在地址栏 `#` 后）
- `components/workspace/`：Sidebar、HomeWelcome、Thread、PlanCard、RunBlock、Composer、PreviewPane、PublishControl、VersionSwitcher、`turns.ts`（对话轮次还原）、`useAppBridge.ts`（预览/公开页共用桥接）；UI 组件使用 Ant Design X + antd + lucide-react
- `components/published/PublishedApp.tsx` + `app/a/[slug]/page.tsx`：公开应用全屏沙箱壳
- `app/api/`：项目、运行（SSE）、取消、回滚、数据、预置项目、发布/公开应用接口
- `lib/agent/`：`plan.ts`、`generate.ts`（生成/修改/修复共用校验与重试）
- `lib/publications.ts`：发布记录、slug 生成与查询；`lib/preview.ts`：预览注入（CSP、`appStorage` 桥接、错误捕获）；`lib/bridge.ts`：服务端所有者/访客数据读写
- `lib/db.ts`、`projects.ts`、`runs.ts`、`llm.ts`、`limit.ts`、`seeds.ts`
- `seeds/`：预置示例应用 HTML

## 关键取舍

- **为什么选 TypeScript**：前后端共用一种语言和一套类型（接口、事件、校验问题清单），与 Next.js App Router 原生契合，部署只需 Node 24 单进程，不需要 Python 后端、容器或额外运行时；对 2 核 2G 的演示服务器最省资源。
- **SQLite（`node:sqlite`）**：Node 24 内置，无原生扩展依赖；单进程下同步写入天然串行，适合匿名演示和低并发。
- **单文件 HTML + 注入运行时**：生成物零外部依赖，便于完整存入单个版本、校验（无外链/无浏览器存储）和隔离预览；应用数据通过 `appStorage` 桥接存在服务端，而不是 localStorage，因此换版本、回滚、换设备后数据都在。
- **版本不可变 + 回滚复制**：历史版本只读，回滚副作用小、可再回滚；所有操作（生成/修改/修复/回滚）统一表现为“新版本”。
- **SSE 而非 WebSocket**：单向流式输出足够，兼容反向代理，实现更简单；浏览器断开后服务端仍继续完成并保存。
- **校验后重试 1 次**：控制成本和延迟；仍失败或用户停止时保留当前版本，不写坏版本。
- **计划确认仅限新建**：首次明确步骤，后续修改/修复直接执行，避免每次被打断。

## 本地运行

环境：Node 24、pnpm。

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local   # 填入模型接口配置
pnpm dev                     # http://localhost:3000
```

环境变量（见 `.env.example`）：

- `LLM_BASE_URL`：OpenAI 兼容接口地址（如 `https://.../v1`）
- `LLM_API_KEY`：接口密钥
- `LLM_MODEL`：模型名
- `DB_PATH`：SQLite 文件路径，默认 `data/dev.db`
- `LLM_REASONING_EFFORT`：可选，默认对 DeepSeek 接口关闭思考（`none`）以加快生成

生产构建：

```bash
pnpm run build
pnpm start
```

生产服务器更新（在服务器仓库目录执行，需已配置 pnpm、PM2 应用 `atoms` 与生产环境变量）：

```bash
npm run deploy    # 或 pnpm run deploy
```

脚本 `scripts/deploy.sh` 依次执行：`git pull --ff-only` → `pnpm install --frozen-lockfile` → `NODE_OPTIONS=--max-old-space-size=1536 pnpm run build` → `pm2 restart atoms`。任意一步失败会立即停止。若 PM2 应用名不同，可执行 `PM2_APP=你的应用名 npm run deploy`。

## 自动化测试（不需要模型密钥）

仓库自带模拟模型和两套浏览器端到端测试，使用独立临时数据库且随机端口，不会影响本地开发数据：

```bash
# 依赖：Python 3 + Playwright（首次需要 python3 -m playwright install chromium）
pnpm test:e2e          # 自动构建、启动模拟模型和应用、跑两套脚本并清理
SKIP_BUILD=1 pnpm test:e2e   # 已构建过可跳过构建
```

- `scripts/mock-llm.mjs`：模拟 OpenAI 兼容流式接口（支持规划、生成、修改、修复、慢速停止）
- `scripts/e2e/flows.py`：计划检查清单确认、生成、数据桥接、统一 Composer 修改、版本时间线、回滚确认、刷新还原步骤、停止
- `scripts/e2e/features.py`：预置项目副本与隔离、一键修复、其余预置应用冒烟、桌面侧栏折叠、移动端对话/预览切换
- `scripts/e2e/publish.py`：发布/重新发布/取消发布复用 slug、公开页访客数据隔离、所有者数据一致、显式快照与回滚不自动上线、sandbox/CSP/noindex
- `scripts/e2e/versions.py`：27 个版本场景下的最近版本条、更多历史面板搜索/空结果/已发布标记、旧版本卡片紧凑化、移动端适配
- `scripts/e2e/a11y.py`：axe WCAG AA 扫描（首页/计划确认/项目工作台）与键盘焦点检查
- `scripts/e2e/run.mjs`：一键运行器，测试结束自动关闭子进程并删除临时数据库

## 验证情况

本地已用模拟模型接口 + Playwright 真实浏览器端到端验证通过：

1. 规划 → 检查清单编辑/增删步骤 → 确认生成 → 预览
2. 在预置/生成的应用里通过 `appStorage` 写入数据并持久化
3. 统一 Composer 对话修改生成新版本，数据保留
4. 版本时间线查看旧版本，确认后回滚，数据保留
5. 刷新后项目、版本、计划、执行步骤、数据都在
6. 慢速生成中途停止，不产生新版本
7. 运行时报错被捕获，一键修复生成新版本
8. 预置项目同一访客复用副本、不同访客互相隔离
9. 越权访问其他访客的项目/版本/数据返回 404
10. 伪造的 `running` 任务在进程重启后被标记为失败
11. 移动端对话/预览切换正常、桌面侧栏可折叠并记忆状态
12. axe WCAG AA 扫描无严重问题、键盘可聚焦到发送按钮并 Enter 发送
13. 发布应用为公开链接：访客数据隔离、所有者数据一致、修改/回滚需重新发布才上线、取消发布失效并复用 slug、公开页 sandbox/CSP/noindex 生效
14. 多版本（27 个版本）：版本条只显示最近 3 个 + 紧跟的更多按钮，更多面板搜索/标记，正在查看的旧版本固定高亮，旧版本对话卡片紧凑化，移动端不溢出

**真实模型验证（2026-12-22，本地，模型 `deepseek-flash`）**：

5 条示例需求全部成功（5/5），均已用真实浏览器打开确认无运行时报错；规划 + 生成总耗时约 86.5 秒、共 31,005 tokens。

| 示例需求 | 结果 | 总耗时（规划+生成） | Token 用量 |
|---|---|---|---|
| 做一个记账应用，可以添加、删除支出并统计总额 | 成功（校验发现使用浏览器存储，自动重试 1 次后通过） | 27.8s | 11,192 |
| 做一个番茄钟，带任务清单 | 成功 | 10.9s | 4,657 |
| 做一个习惯打卡工具，按天记录 | 成功 | 26.3s | 5,446 |
| 做一个待办清单，可以勾选完成和按状态筛选 | 成功 | 9.4s | 4,390 |
| 做一个体重记录工具，记录每天体重并显示变化 | 成功 | 12.2s | 5,320 |

核心演示也在真实模型生成的应用上验证通过：在记账本里记一笔 ¥12.50 → 对话修改按钮文案（生成新版本，数据保留）→ 回滚到旧版本（复制为新版本，数据保留）。

费用说明：本次记录的是 token 用量（明细在本地 `usage_log` 的 `prompt_tokens` / `completion_tokens`）；金额需按所用模型的输入/输出单价换算，未在仓库内写死价格以免失真。

**线上部署验证（2026-12-23）**：已在生产服务器完成部署并通过线上验证，在线环境可正常使用（`npm run deploy` 一键更新）。演示录屏待补充。

## 完成程度

已全部可用（本地 e2e + 真实模型 + 线上部署三层验证）：

- 核心流程：需求 → 规划确认（3–5 条可编辑检查清单）→ 流式生成（ThoughtChain 执行过程 + 一键停止）→ 沙箱预览 → 对话修改 → 版本回滚
- 延展能力：应用数据持久化（跨版本/回滚/刷新保留）、一键修复（运行时报错捕获）、预置项目副本、发布为公开链接 `/a/{slug}`（访客数据隔离）、移动端适配、限流与用量记录
- 工程质量：模拟模型 + 5 套 Playwright 浏览器 e2e（flows/features/publish/versions/a11y，含 axe WCAG AA 扫描与键盘焦点检查）、一键部署脚本、真实模型 5 条示例 5/5 成功（总耗时约 86.5s、31,005 tokens）

未做（有意取舍或待扩展）：

- 注册与账号系统（按需求无需注册，匿名 Cookie 即可）
- 多文件工程与打包产物（按需求生成单文件 HTML）
- 多模型对比、Remix、版本 HTML 差异对比、数据导出/导入（后两项见扩展优先级）

## 扩展优先级

如果继续投入时间，按这个顺序扩展：

1. **按计划步骤的细粒度进度与单步重试**：生成进度按计划步骤推进展示，校验失败时只重做失败步骤而不是整篇重试——省 token、体验更连贯（目前只有整体流式进度与整篇重试 1 次）
2. **用量统计面板与预算告警**：用户能看见当日剩余调用次数与花费，超预算告警（目前只有服务端限流，用户无感知）
3. **版本差异对比与分页**：多版本时按需加载 HTML，相邻版本差异视图，让「改了什么」一目了然
4. **数据导出/导入**：应用数据导出为 JSON，支持跨项目/跨设备迁移，保留用户数据自主权
5. **可选账号与云端同步**：保持无需注册的匿名体验，可选登录后数据跨设备同步，向真实产品演进
