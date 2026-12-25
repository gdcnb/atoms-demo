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
- `lib/verify/` 自动验收：`spec.ts` 流程/报告结构（前后端共用）+ 防放宽校验，`probe.ts` 注入候选页的执行探针，`runner.ts` 父页面可见验收小窗 + iframe 执行器；`components/workspace/VerificationPanel.tsx` 展示检查项
- `lib/` db、auth、projects、llm、agent/（plan、generate、acceptance、attribution、patch）、verify/、bridge、limit
- `seeds/` 预置项目
- 工作台采用三栏布局（项目导航 / 对话线程 / 预览画布），左侧栏可折叠为图标栏（状态存 localStorage）并把空间让给对话与预览，移动端「对话 / 预览」切换；执行步骤持久化到 `runs.steps`，`GET /api/projects/:id` 返回 runs 与版本元数据，刷新后可还原计划、执行过程、版本产物卡片

## 数据模型
表结构以 `lib/db.ts` 为准。

## 接口
- GET/POST `/api/projects`，GET `/api/projects/:id`（含 publication 元数据、版本验收结果、待验收候选 `pendingCandidate`）
- POST `/api/projects/:id/runs`：plan/generate/modify/fix，返回 SSE（事件 run、step、delta、candidate、plan、error、done）；generate/modify/fix 只产出候选，run 保持 running。modify 支持 `continueRunId` + `conditionId` 复用同一修改任务；反馈条件只作修改后辅助核对，不再修改前跑基线
- POST `/api/projects/:id/feedback-conditions`：修改前轻量路由用户反馈——`condition`（编译成可核对条件流程，作为修改后的辅助核对）、`direct`（样式/视觉等具体但无法自动核对，直接修改）、`clarify`（真正信息不足才问一次）；同一版本已追问仍未改代码时禁止再次追问，降级直接修改；不再做修改前条件基线
- POST `/api/runs/:id/condition`：兼容旧接口；修改前条件基线门禁已取消，返回 `proceed:true`（条件核对仅作为修改后辅助参考）
- POST `/api/projects/:id/draft/discard`：放弃未验证完的工作草稿，下一轮从当前已保存版本重新开始
- POST `/api/runs/:id/accept`：候选验收报告通过（或人工关闭误报项后解除全部阻断）时保存为不可变版本并结束任务；支持 `waiveCheckIds`，允许对失败任务/候选提交，仍有阻断项时只记录关闭进度并返回 `saved:false`；重复调用幂等
- POST `/api/runs/:id/repair`：只在候选被可用性检查判定 `blocked`（页面确认不可用）时调用；按候选阶梯升级（候选 1 单独诊断后重写组件，候选 2 换实现并切增强模型），达到上限或 token 预算耗尽后结束任务并保留人工验证兜底；流程/回归/条件问题不再进入这里
- POST `/api/runs/:id/recover`：流程失败后的运行时观察-恢复；输入失败流程/步骤、失败证据与当前页面可见状态，只返回允许插入失败步骤前的操作步骤（拒绝任何断言/流程改写），由 runner 从干净 iframe 重放；断言保持冻结
- POST `/api/runs/:id/reject`：验收器自身无法运行时结束任务，不用模型修改应用
- GET `/api/runs/:id/candidate`：读取最新候选 HTML（含 `flows` / `attempt` / `status` / `baseVersionId`），供尚未保存的候选在沙箱里手动验证与失败后人工兜底
- POST `/api/runs/:id/manual-accept`：人工验证兜底保存——接受该 run 最新未保存候选（`pending` 或 `failed`），`running` 时先中止在途修复/诊断模型调用；不再用自动验收结论阻止保存，保留已有检查作为待确认证据
- POST `/api/projects/:id/versions/:versionId/waive`：人工关闭已保存版本的失败项，只更新 `version_checks.report` 并重算结论，不改版本 HTML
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
- 新项目：需求 → 规划 3–5 条（每条「标题｜验收标准」）→ 用户确认或编辑 → 页面实现规格（`lib/agent/spec.ts`：views/data/controls/states/interactions/design；默认模型小调用，失败重试一次后降级不阻断）→ 流式生成（Prompt 含工程架构、视觉交互设计规范、基座指南、参考骨架示例与规格）→ 静态校验（含规格控件 id / 数据键契约与重复 id）→ 编译验收流程（生成模式附规格，优先使用规格控件 id/文案）→ 注入视觉交互设计基座 → 保存为候选（不写 `versions`、不改当前版本）→ 浏览器自动验收 → 页面可用即由 `accept` 保存为版本；自动验证发现的问题作为待人工回归项保留，不阻断保存
- 修改（反馈条件路由 + 直接修改 + 人工回归）：用户反馈 → 三态路由：`condition` 编译成浏览器可核对的目标条件（`source=requested`，断言冻结），只作为修改后的辅助核对流程，不再修改前跑基线；`direct` 针对样式/视觉/文案等具体但无法客观核对的反馈直接修改；`clarify` 仅在无法判断元素/期望时问一次，用户补充后不再追问并降级为直接修改。反馈条件不再作为修改前门禁：基于当前版本（或未验证完的工作草稿）生成修改候选（候选 0 默认模型最小补丁，响应先给根因/依据；失败时补丁不可用回退全量）；候选升级（候选 1 单独诊断后重写、候选 2 换实现并切 `LLM_ESCALATION_MODEL`）只在确认页面不可用时触发，流程/条件问题不再自动改应用；每轮最多 3 个候选 + `MAX_RUN_TOKENS` 累计 token 预算（超限停止并说明），保留人工终止
- 尝试账本与上下文：候选记录条件基线/进度、根因假设、策略、模型档位与改动摘要；下一轮/修复只带最近几次摘要（不塞完整历史 HTML）并提示不要重复已失败改法；同时支持未验证完就停止的候选作为下一轮草稿（界面提示、可放弃）
- 页面实现规格与视觉交互设计基座：生成前用默认模型产出紧凑规格（views/data/controls/states/interactions/design；控件 id 与数据键客观校验，文案/交互作为设计与验收指引），生成器与验收编译器共用；候选表惰性新增 `spec` 列保存 JSON。`lib/agent/designBase.ts` 提供内联视觉交互基座（约 9KB CSS + 约 3KB `window.atomsUI` 运行时，未压缩），规范对齐 Open Props / Radix Colors / Material 3 / Apple HIG / WAI-ARIA APG / Ant Design：语义色/间距/字号/圆角/阴影/动效 token、reset 与焦点环、按钮/表单/卡片/列表/空态/骨架/spinner/toast/dialog/tabs 组件与 hover/active/focus-visible/disabled 状态、44px 触控与 reduced-motion；`atomsUI.toast`、`atomsUI.confirm`（原生 `<dialog>`，ESC/遮罩取消、焦点归还）、`atomsUI.setBusy`。`ensureDesignBase` 幂等注入到 `<head>` 开头（模型样式之前）并补 viewport；generate 强制注入，modify/fix/repair 仅在源 HTML 已有基座时恢复/保留（历史旧版本不回填）；`stripDesignBase` 在验收流程编译前剥离基座，避免基座类名干扰 `cssSelectorIssues`；`ATOMS_SPEC=off` / `ATOMS_DESIGN_BASE=off` 可关闭。
- 保存规则（自动验证只作辅助）：只有页面可用性检查（打开后白屏/启动脚本报错/一直 loading、带已有数据打开失败，且全新 iframe 复现确认）失败才禁止自动保存新版本；其他情况（流程断言/定位失败、回归流程失败、目标条件未通过、验收编译失败/未完成）都保存新版本。基础版本已失败的历史遗留项标记“历史遗留”，不重复当作本次新问题。流程失败默认不触发自动修改应用，只把问题列入待人工回归清单（带自动归类与证据）；不强制人工确认，用户可先使用新版本或继续反馈
- 修复：只有确认页面不可用时才进入有界修复重试（报错 + 当前 HTML + 计划/条件上下文 + 最近消息 → 完整 HTML → 静态校验 → 保留/重绑验收流程 → 再验收）；仍不可用则结束任务并保留人工验证兜底。自动验收中的流程误报走运行时观察-恢复，不改写应用代码
- 静态校验：结构完整、未被长度截断、大小在上限内、无外部链接、未使用浏览器存储、无指向站内路径的死链（`#` 锚点、外链、mailto/tel/javascript: 放行）、脚本语法可编译（`node:vm` 只编译不执行）、脚本不能为空/只有注释/包含占位省略写法（`placeholder-script`，触发重试）、重复 id（`duplicate-id`）、生成模式下规格要求的控件 id 与数据键缺失（`spec-missing`，列出缺失项）。`duplicate-id` 与 `spec-missing` 属提示性检查：首次发现会带问题清单走整体重试一次，重试后仍存在则保留可用页面并把提示项写入过程记录，不阻断生成（避免规格或模型命名偏差把可用页面判死）
- 生成的重试阶梯：问题归属到计划步骤（关键词规则表，归属不到走整体）→ 最小补丁重试（SEARCH/REPLACE 模糊应用，任一块失败即整单失败）→ 回退定向全量重试 → 仍失败报错（含步骤名）并保留当前版本；规格契约/重复 id/占位脚本等页面级问题不归属单一步骤，直接带缺失清单全量重试；其中契约/重复 id 重试后仍只剩提示项时接受当前页面并发出提示；每次调用前检查停止信号并计限流额度
- 步骤进度：生成提示词约定每开始一步输出 `<!--STEP:n-->` 注释，流中增量解析为 `step_progress` 事件；存储前移除标记；模型漏标时优雅降级（只影响展示精细度）。`runs.steps` 存计划步骤对象（title/criteria/status），失败与停止时每步状态持久化，刷新可还原
- 停止用 AbortController；进程重启后由 `instrumentation.ts` 把遗留的 running 记录标记为失败

## 自动验收（辅助人工回归）
- 目的：把自动验收作为“在真实浏览器里走一遍流程”的辅助质检，给用户提供问题证据与走查清单，而不是版本裁判。结论三级：完整通过 / 可用但有未回归项（`partial`，含流程失败、容错风险、未执行流程） / 页面不可用（`blocked`，仅可用性检查失败）；可用版本照常保存，问题交给用户人工走查确认。
- 验收流程先于实现确定：来源是用户确认的计划验收标准或修改要求。HTML 生成后再调用一次模型，只负责把流程编译成操作步骤（`fill/click/press/select/expectText/expectVisible/expectHidden/expectCount/expectValue/expectNonEmpty/expectNoOverflow/reload` + 定位器；`expectNoOverflow` 用 `scrollWidth/scrollHeight` 对比 `clientWidth/clientHeight` 检查元素内文字是否超出边框）。编译结果必须通过结构校验；保留的旧流程只能改定位器，断言/操作顺序/输入变化或删除旧流程会被拒绝，删除必须附带修改要求里的原话。修复时不允许删改任何流程；编译失败时修改/修复退回旧流程并标注，首次生成返回空流程并标注“自动验证未完成”，页面可用仍可保存版本并把未生成流程列为待人工回归项。编译后调用 `flowLintWarnings` 做静态疑点提示（不阻断运行/保存）。
- 通用检查：打开无未捕获错误且有实际可见内容；存储慢返回（900ms）时仍显示；存储读写被拒绝时仍能显示；项目已有数据时能打开。其中 `open` 与 `existing-data` 是可用性检查（唯一硬阻断），失败会在全新 iframe 重试一次确认，两次失败才判 blocked；`slow-storage`/`storage-error` 降为容错风险提示，不阻断保存；无数据时 `existing-data` 跳过不算待确认项。白屏判断基于真实布局/可见性（`innerText` 在 body 隐藏时会退回 textContent，必须先用布局判断）。
- 定位器语义：`label` 只解析到关联的表单控件（`<label for>`/包裹 `<label>`/`aria-label`/`aria-labelledby`），不匹配外层容器或 `<label>` 本身，避免命中整页 wrapper；`select` 优先取 `SELECT`、`fill` 优先取可输入元素，动作与目标类型不匹配归 `verifier` 而非 `assertion`。
- 流程执行：每条流程用独立内存测试存储从空数据开始，通过 `reload` 拆分重挂 iframe 验证持久化；操作前检查可见、未禁用、未被遮挡，断言轮询等待；页面未捕获错误直接失败。验收 iframe 在视口内正常运行，不把 CSS 动画/过渡归零（否则依赖 `transitionend`/`animationend` 的交互会被破坏）；每步前与动作后调用探针 `waitForReady`：等待有限动画/过渡（`document.getAnimations()`，忽略无限装饰动画）、可见加载态（`aria-busy`、progressbar、loading/spinner/skeleton、加载中/转动中/请稍候等文案）、`appStorage` 在途请求以及包裹后的 fetch/XHR，再继续动作/断言；动作轮询 3.5s、断言轮询 6s，超时在失败详情说明仍在加载/动画中。断言不改变页面状态，同一批次内遇到断言失败会继续执行后续断言并收集全部未通过项（最多 8 条），一次报全，避免修复一轮只看到第一条；动作失败、页面报错或超时仍立即停止。失败带 `code`：`target`（定位不到元素）、`overlay`（被浮层遮挡）、`assertion`（界面未达预期）、`layout`、`app-error`、`timeout`、`verifier`（疑似验收器定位误判），并给出辅助归类 `issueKind`（usability/app/flow/flaky/risk/infra）供用户人工回归时排序参考，不直接决定是否改应用。定位不到目标但页面存在同名可见控件/文字时标 `verifier`；失败 detail 同时附带匹配总数、可见数、`nth` 取值和页面可见控件/文字摘要，供人工对照与复现。
- 失败复现、归类与运行时恢复：可恢复类流程失败（`target`/`overlay`/`assertion`/`timeout`/`verifier`）先在全新 iframe 复跑确认：两次都失败才算稳定；第二次通过则跑第三次分辨偶发通过/失败（`flaky`）。稳定失败后由客户端调用 `POST /api/runs/:id/recover` 做最多 2 轮运行时观察-恢复：把失败步骤、冻结断言与当前页面可见状态交给模型，只允许在失败步骤前插入 `click/fill/select/press/reload` 中间操作（服务端拒绝任何 `expect` 断言和流程改写），再从干净 iframe 重放；恢复成功则流程通过并记录 `recovery`（断言仍冻结，仍会拦住真实问题），仍失败则保留问题与恢复尝试记录。
- 执行环境：验收 iframe 放在右下角可见的验收小窗里（460px 宽，内部 1280×800 布局后等比缩放；`pointer-events:none` 不拦截用户操作；`aria-hidden` 避免与对话区验收面板重复播报），让用户直接看到应用被自动操作，标题实时显示当前检查项和“自动验证辅助，可用即保存、问题待人工回归”。不能 `display:none` 或移出视口：Safari/WebKit 会节流离屏 iframe 的定时器，导致验收超时。沙箱无 `allow-same-origin`、与预览相同的 CSP；注入探针先于应用脚本执行并保存原生 API。隐藏/离屏 iframe 可能暂停 CSS 动画，验收样式仍把动画/过渡归零，避免元素停在 opacity:0 造成误报。页面在后台标签页时，等回到可见再开始下一项检查，避免 Safari 后台定时器节流。
- 人类可读失败文案：`VerifyStep.desc` 保存中文步骤说明（编译/修正提示词要求每步输出，校验丢弃含 `#id`/`.class`/选择器/代码的描述，不参与 `flowSignature`/`coreStepKey`，旧流程可由新输出补全）；探针在旧流程没有 desc 时从 DOM 推导自然名称（如 `#mask` 内的标题“恭喜中奖”→「恭喜中奖」弹窗，按钮文字→「开心收下」按钮），失败 detail、期望/实际摘要、快照红框 label 不显示 CSS 选择器；旧报告由界面基于快照 DOM 转换历史选择器文案。
- 编译期 CSS 定位器校验：从 HTML 的 id/class 属性、`getElementById`/`$()`、`className`/`classList` 与 CSS 提取真实标识，纯 CSS 定位器引用不存在的 id/class 时反馈模型重试一次（例如 `#rec .rec` 修正为 `#recList .rec`）；重试仍不存在时保留流程交给验收与通用检查拦截，避免误伤白屏等残缺页面。
- 生成提示词约定：异步加载数据必须给出可观察加载态（`aria-busy="true"` 或可见“加载中…”），完成/失败后切换内容并清除加载状态；流程断言加载后的最终内容，不断言加载占位。
- 结论与门禁：只有可用性检查失败（`usabilityFailure`：open / existing-data）判 `blocked`；其余包括流程失败、所有流程都失败、回归失败、`slow-storage`/`storage-error` 失败、`incomplete` 等均为可用，保存为 `partial`（还有待人工回归项）或 `passed`。服务端按检查项重算，不信任客户端自报。`accept` 对可用报告一律保存新版本并写入 `version_checks`，返回 `pendingCount` 与问题报告；可用性检查经人工二次确认 waive 后也允许保存（保留未执行流程占位）。回滚复制来源流程与结果；modify/fix 自动标记基础版本已有的历史失败。
- 人工回归与关闭：失败/未执行流程项可标记 `waived`（人工确认没问题后关闭），服务端写入 `{at, note:"人工回归确认正常"}` 并重算 verdict/ok；`applyWaivers` 支持失败与未执行项；`computeVerdict`/`hasRegressionFailure` 忽略已关闭项与可选跳过检查（如无数据时的 `existing-data`），原始失败 detail/错误记录保留不删。人工关闭只属于当前候选/版本，不继承到新版本。界面在失败节点提示“自动验证仅作为辅助，可能存在误判”并显示自动归类标签，提供「手动验证」（已保存版本切到预览；未保存候选/不可用兜底打开独立沙箱 `CandidatePreviewDialog`，无 `allow-same-origin` + 独立内存存储）与「确认没问题，关闭此项」；预览顶部横幅展示待人工回归数量、「确认全部正常」（一次 waive 当前版本全部待回归项，`data-confirm-all-issues`）和「发现问题，继续修改」，可用性项关闭需二次确认。已保存版本通过 `POST /api/projects/:id/versions/:versionId/waive` 只更新 `version_checks.report`（不改不可变 HTML）；尚未保存的候选通过 `accept` 的 `waiveCheckIds` 记录关闭进度，仍有阻断项返回 `saved:false`，全部解除后保存版本并清空 run 错误。
- 失败处理：流程/回归/条件失败不再触发自动改应用，也不丢弃可用候选；`repair` 接口只接受可用性检查失败的报告（blocked）：候选 0 → 候选 1 单独诊断后重写组件 → 候选 2 换实现并切增强模型（补丁优先，不可用回退全量，`MAX_REPAIR_ATTEMPTS=2`），仍不可用则结束任务并保留人工验证兜底。流程问题改由失败复现、自动归类与运行时观察-恢复处理；旧 `reviewAcceptance` 保留但不再作为自动验收处理路径。断线与恢复保持：候选落库，`pendingCandidate` 续验；取消/验收器异常 `reject` 结束任务。验收/修复期间用 Composer 停止按钮取消任务：立即 abort 在途探针、取消并落库 failed，不保存候选，Safari/WebKit 视口内小窗和后台暂停规则保持不变。
- 断线与恢复：候选落库；页面关闭后 run 保持 running，下次打开项目由 `pendingCandidate` 自动继续验收；取消/验收器故障（`reject`）结束任务并清理待验收状态。
- 绘制可见性与溢出：`isVisible` 只做几何/样式判断；`expectVisible`/`expectHidden`/`expectText` 进一步用 `paintCheck` 采样文本 Range 行中心点或元素中心点，通过 `elementFromPoint` 判断是否被 `clip-path`、`overflow`、圆角或兄弟元素覆盖；`expectNoOverflow` 检查元素内容是否溢出自身边框并给出可视区域与实际内容尺寸。DOM 存在但未真正绘制时返回 `layout` 失败与自然语言证据（并附加遮挡元素红框/快照），作为待人工回归问题保存（不再自动改应用）。流程编译要求轮播、奖池、列表等多项展示至少断言 2–3 个代表性可见条目。
- 定向/分阶段验证：`VerificationReport.incomplete` 标记尚未跑完全部流程的定向报告，仅作提示，不再强制 blocked 或拒绝保存；`verifyCandidate` 的 `focusFlowIds`/`conditionOnly` 保留用于按需检查，但修改流程不再修改前跑条件基线，普通生成/修改均走全量验收；验收未完成时可保存并提示人工走查。
- 取消进行中的自动验收：不设专用「终止验收」按钮（自动验证为辅助、可用即保存，专用终止按钮会误导并丢弃可用候选，且在四处重复）；验收或修复期间由 Composer 的「停止生成」按钮取消整个任务：abort 时立刻销毁所有验收 iframe（并 reject 尚在加载的 iframe ready Promise）结束在途探针命令，客户端验收 Promise 与 abort 竞速立即返回，取消接口去重且无论是否撞上流收尾都立即将 run/待验收候选落为 failed；刷新项目详情前等待取消落库，避免卡片停在 loading。不保存候选、当前版本不变。验收小窗标题显示“自动验证辅助 · 可用即保存”，保留「人工验证」接管按钮；想接管当前候选点「人工验证」，想放弃本次候选点 Composer 停止按钮。
- 失败现场快照：已人工关闭的检查打开问题现场为只读状态，显示「人工关闭」徽标与确认时间，仅保留关闭按钮。探针在流程断言失败（同一批次收集全部失败）或动作/报错失败时，克隆当前已渲染 DOM（同步 input/textarea/select/details 当前状态），剔除脚本、事件属性、`javascript:` 链接、iframe/object 和验收探针节点，记录视口尺寸、滚动位置以及问题区域文档坐标，写入 `VerificationCheck.visual`（`html` ≤ 80KB、`highlights` ≤ 8）；通用硬检查失败通过探针 `capture` 指令采集当前页面。红框优先指向页面上的相近可见文案/控件（归一化后按字符相似度查找，仅用于高亮和“期望/实际”提示，不改变断言判定），遮挡同时标目标和遮挡元素，找不到则框整页。服务端 `sanitizeCheckVisual` 与展示前都清洗；界面用 `sandbox=""` 静态 iframe + 严格 CSP + 纯 CSS 聚焦渲染快照并叠加红框/编号，不执行任何脚本、不带 `allow-same-origin`，不引入截图库或 PNG。旧报告无 `visual` 时回退纯文字。DOM 快照不还原 canvas/视频/动画。
- 输入值断言与进度诊断：流程 DSL 增加 `expectValue`（校验输入框值，避免用整页文字断言输入框内容）与 `expectNonEmpty`（检查列表/文本容器里实际显示非空文字，用于“旧数据空白/内容不显示”类条件）；每条流程记录断言进度 `progress{passed,total}` 与紧凑布局诊断 `diagnostics`（目标矩形、遮挡元素、祖先/目标关键 `clip-path`/`overflow`/`transform`/`z-index`），供条件进度与修复模型使用；`conditionOnly` 模式只跑反馈条件，用于修改前确认当前版本不满足
- 加载不可用与前置阻塞：`boot` 等待可见加载态（`aria-busy`/加载中/请稍候等）结束，超时仍不结束判「页面一直停留在加载中」并不再跑后续流程（生成跳过流程的「未执行」占位以防人工关闭后误判通过）。流程步骤可标 `phase:"setup"` 表示创建测试数据的前置步骤；前置失败后 runner 记录失败能力签名（忽略输入值/期望文案），共享同一前置的后续流程标 `skipped` + `blockedBy`，界面显示「未执行（前置阻塞）」，不重复触发修复。
- 人工验证兜底（不可用/主动接管）：自动验证不可靠，不能作为能否保存的唯一标准；正常可用候选会直接保存，无需先点人工验证，但兜底通道完整保留。只要某轮产生了未保存候选（尤其是确认页面不可用、自动验收被停止、刷新后、不可用修复耗尽），对话执行卡片头部常驻「人工验证」入口、验收小窗/面板/预览横幅的「人工验证」按钮与失败运行卡片「人工验证并保存」均可用（点击时携带检查快照；修复等待中点击会中止在途修复模型保存上一候选）；支持 n 轮对话后回来补救（已有更新版本时保存前提示将创建新版本并设为当前版本）。点击后把最新候选保存为「人工验证中」版本（`manual.state=pending`，verdict 统一 `partial`/`ok:false`，保留自动失败/未执行流程证据，不伪装通过）；打开失败/可用性检查失败时保存前二次确认；这是自动误判不可用时的强确认 override，不退出流程。预览横幅走查后点「确认正常」等价于全部人工关闭（失败/未执行流程及失败硬检查写入 `waived` 和「人工验证确认正常」，结论 passed）。验收中途停止会保存部分检查结果（`stopped:true`），仍可作为下一轮工作草稿。
- 验收的边界：只证明需求/计划里写明且被编译成流程的行为，不证明所有边界，也不能作为唯一版本门禁；流程失败只报告为待人工回归问题，由用户在预览中确认。仍需用故障注入样本、干净页面样本和真实模型多次运行统计误报/漏报率、首次通过率与恢复成功率，而不是只看一份报告。

## 生成提示词硬约束
1. 只输出一个完整 HTML，CSS/JS 内联，不引用外部资源
2. 数据只用 `await window.appStorage.get(key)` / `set(key, value)`，禁用 localStorage
3. 修改时沿用原数据键并兼容旧数据
4. 适配手机屏幕，处理空状态
5. 首次生成时每完成一个计划步骤输出一行 `<!--STEP:n-->` 进度标记（存储前移除，漏标不影响校验）
6. 单文件应用没有多页面：`<a>` 的 href 禁止指向站内路径（如 `/about.html`），页面切换用视图切换或页内锚点；占位交互用按钮；外链才用 `href="https://…" target="_blank" rel="noopener noreferrer"`
7. 稳定性：先同步渲染完整界面再异步读数据（禁止脚本顶层 `await`），读取加 try/catch 并在空值/格式不符时用默认值；禁止 eval/new Function；脚本放在 body 末尾并确保访问的元素已存在。验收会实际执行这些行为，提示词只是第一道预防。
8. 首次生成 Prompt 为结构化指引：输出要求、工程稳定性（单一 state + render、事件委托、加载态 finally 清除、转义输入）、视觉交互设计（先定视觉方向与 3–5 色主题、层级/8pt 间距/移动优先、全部状态、hover/active/focus-visible/disabled、即时反馈、危险操作 `atomsUI.confirm`、动效 120–240ms）、功能完整性（逐项实现规格 views/controls/data/states/interactions，控件 id 与文案与规格一致）、输出前自查、参考骨架示例（约 70 行，只示范结构）与规格 JSON；建议完整优先、尽量 ≤800 行（旧 600 行软约束实测 42% 被突破且无保护作用）。修改/修复 Prompt 保持原样，只保留/恢复已有基座。

## 预览与安全
- `srcdoc` + `sandbox="allow-scripts allow-forms allow-modals"`（无 `allow-same-origin`）
- 渲染时注入数据桥接、错误捕获脚本和 CSP（禁止外部请求）
- 父页面校验 `event.source`；项目 ID 取自父页面；限制单条数据大小
- 自动验收使用同样的 sandbox/CSP，但 `appStorage` 换成父页面内存存储，不读写真实项目数据；探针先于应用脚本注入并保存原生 API
- 捕获到报错时显示“一键修复”，修复候选同样通过验收后才成为当前版本；空白检测等运行时报错只作为预览兜底，不替代验收门禁

## 限流
每访客每天 20 次模型调用，每 IP 40 次，全站 200 次；同一访客同时 1 个任务；输入最长 2000 字。
IP 取自反向代理的 `X-Forwarded-For`。调用前先写 `usage_log`（重试也计），返回后补 token 和耗时。
