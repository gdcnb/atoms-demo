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
- POST `/api/projects/:id/runs`：plan/generate/modify/fix，返回 SSE（事件 run、step、delta、candidate、plan、error、done）；generate/modify/fix 只产出候选，run 保持 running。modify 支持 `continueRunId` + `conditionId` 在同一任务上先生成反馈条件基线、再继续生成候选
- POST `/api/projects/:id/feedback-conditions`：修改前先路由用户反馈——`condition`（可核对条件，返回流程与当前版本 HTML 供基线验收）、`direct`（样式/视觉等具体但无法自动核对，跳过基线直接修改）、`clarify`（真正信息不足才问一次）；同一版本已追问/已满足/无法核对仍未改代码时禁止再次追问，降级 `direct`
- POST `/api/runs/:id/condition`：接收当前版本基线；当前版本不满足 → 记录基线进入修改；条件已满足 → 做一次辨别力重试（重写能区分当前/修复后的条件），仍无区分度或重试失败 → 自动转 `direct` 直接修改；基线无法完成同样降级 `direct`，不得把用户卡在修改前
- POST `/api/projects/:id/draft/discard`：放弃未验证完的工作草稿，下一轮从当前已保存版本重新开始
- POST `/api/runs/:id/accept`：候选验收报告通过（或人工关闭误报项后解除全部阻断）时保存为不可变版本并结束任务；支持 `waiveCheckIds`，允许对失败任务/候选提交，仍有阻断项时只记录关闭进度并返回 `saved:false`；重复调用幂等
- POST `/api/runs/:id/repair`：候选验收未通过——先忽略历史遗留失败，只剩历史项时不修复；必要时做受保护流程修正（同一候选，不改应用，条件断言冻结）；疑似验收器误判（`verifier`）转人工复核；其余按候选阶梯升级（候选 1 单独诊断后重写组件，候选 2 换实现并切增强模型），达到 3 个候选上限或 token 预算耗尽后结束任务、说明尝试与未满足条件并保留当前版本；失败候选不保存，下一轮从当前版本开始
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
- 新项目：需求 → 规划 3–5 条（每条「标题｜验收标准」）→ 用户确认或编辑 → 流式生成 → 静态校验 → 编译验收流程 → 保存为候选（不写 `versions`、不改当前版本）→ 浏览器自动验收 → 通过后 `accept` 保存为版本
- 修改（反馈条件闭环 + 直接修改兜底）：用户反馈 → 三态路由：`condition` 先编译成浏览器可核对的目标条件（`source=requested`，断言冻结）并在当前可见版本上跑基线；`direct` 针对样式/视觉/文案等具体但无法客观核对的反馈，跳过条件与基线直接修改（保留已有功能回归检查）；`clarify` 仅在无法判断元素/期望时问一次，用户补充后不再追问并降级 `direct`。条件已在当前版本满足时先做一次辨别力重试（可写更强条件则重新基线，否则降级 `direct`）；基线无法完成也降级 `direct`。确认需要修改后，基于当前版本（或未验证完的工作草稿）生成候选：候选 0 默认模型最小补丁（响应先给根因/依据）→ 候选 1 默认模型单独诊断后重写组件 → 候选 2 换实现并切增强模型（`LLM_ESCALATION_MODEL`，DeepSeek 接口默认 `deepseek-v4-pro`，可关闭）；每轮最多 3 个候选 + `MAX_RUN_TOKENS` 累计 token 预算（超限停止并说明），保留人工终止
- 尝试账本与上下文：候选记录条件基线/进度、根因假设、策略、模型档位与改动摘要；下一轮/修复只带最近几次摘要（不塞完整历史 HTML）并提示不要重复已失败改法；同时支持未验证完就停止的候选作为下一轮草稿（界面提示、可放弃）
- 保存规则（含反馈条件的修改）：目标条件可量化改善（进度子项增加或完成）且无新破坏（硬检查新失败或原本通过已有流程新失败）才保存；基础版本已失败的历史遗留项不阻塞、不触发自动修复，保存后在界面标“历史遗留”；无改善/新破坏的候选丢弃并从当前版本重新开始；部分改善保存时明确标注“已改善，仍有未完成项”
- 修复：报错 + 当前 HTML + 计划 + 最近几条消息 → 完整 HTML → 静态校验 → 保留全部旧验收流程并重新绑定定位器 → 浏览器验收通过才存版本
- 静态校验：结构完整、未被长度截断、大小在上限内、无外部链接、未使用浏览器存储、无指向站内路径的死链（`#` 锚点、外链、mailto/tel/javascript: 放行）、脚本语法可编译（`node:vm` 只编译不执行）、脚本不能为空/只有注释/包含占位省略写法（`placeholder-script`，触发重试）
- 生成的重试阶梯：问题归属到计划步骤（关键词规则表，归属不到走整体）→ 最小补丁重试（SEARCH/REPLACE 模糊应用，任一块失败即整单失败）→ 回退定向全量重试 → 仍失败报错（含步骤名）并保留当前版本；每次调用前检查停止信号并计限流额度
- 步骤进度：生成提示词约定每开始一步输出 `<!--STEP:n-->` 注释，流中增量解析为 `step_progress` 事件；存储前移除标记；模型漏标时优雅降级（只影响展示精细度）。`runs.steps` 存计划步骤对象（title/criteria/status），失败与停止时每步状态持久化，刷新可还原
- 停止用 AbortController；进程重启后由 `instrumentation.ts` 把遗留的 running 记录标记为失败

## 自动验收（版本门禁）
- 目的：把“生成了合法 HTML”升级为“在真实浏览器里跑过核心行为”。验收结论分三级：完整通过 / 可用但有未通过项 / 不可用；当前版本只接受前两种，坏候选不进入版本历史、不改变预览，未通过项与原因可见。
- 验收流程先于实现确定：来源是用户确认的计划验收标准或修改要求。HTML 生成后再调用一次模型，只负责把流程编译成操作步骤（`fill/click/press/select/expectText/expectVisible/expectHidden/expectCount/expectValue/expectNonEmpty/expectNoOverflow/reload` + 定位器；`expectNoOverflow` 用 `scrollWidth/scrollHeight` 对比 `clientWidth/clientHeight` 检查元素内文字是否超出边框）。编译结果必须通过结构校验；保留的旧流程只能改定位器，断言/操作顺序/输入变化或删除旧流程会被拒绝，删除必须附带修改要求里的原话。修复时不允许删改任何流程；编译失败时修改/修复退回旧流程并标注，首次生成直接报错，不拿“没有流程的候选”冒充通过。
- 通用检查：打开无未捕获错误且有实际可见内容；存储慢返回（900ms）时仍显示；存储读写被拒绝时仍能显示；项目已有数据时能打开。白屏判断基于真实布局/可见性（`innerText` 在 body 隐藏时会退回 textContent，必须先用布局判断）。
- 定位器语义：`label` 只解析到关联的表单控件（`<label for>`/包裹 `<label>`/`aria-label`/`aria-labelledby`），不匹配外层容器或 `<label>` 本身，避免命中整页 wrapper；`select` 优先取 `SELECT`、`fill` 优先取可输入元素，动作与目标类型不匹配归 `verifier` 而非 `assertion`。
- 流程执行：每条流程用独立内存测试存储从空数据开始，通过 `reload` 拆分重挂 iframe 验证持久化；操作前检查可见、未禁用、未被遮挡，断言轮询等待；页面未捕获错误直接失败。验收 iframe 在视口内正常运行，不把 CSS 动画/过渡归零（否则依赖 `transitionend`/`animationend` 的交互会被破坏）；每步前与动作后调用探针 `waitForReady`：等待有限动画/过渡（`document.getAnimations()`，忽略无限装饰动画）、可见加载态（`aria-busy`、progressbar、loading/spinner/skeleton、加载中/转动中/请稍候等文案）、`appStorage` 在途请求以及包裹后的 fetch/XHR，再继续动作/断言；动作轮询 3.5s、断言轮询 6s，超时在失败详情说明仍在加载/动画中。断言不改变页面状态，同一批次内遇到断言失败会继续执行后续断言并收集全部未通过项（最多 8 条），一次报全，避免修复一轮只看到第一条；动作失败、页面报错或超时仍立即停止。失败带 `code`：`target`（定位不到元素）、`overlay`（被浮层遮挡）、`assertion`（界面未达预期）、`app-error`、`timeout`、`verifier`（疑似验收器定位误判），用于决定重绑流程、人工复核还是修应用。定位不到目标但页面存在同名可见控件/文字时标 `verifier`，避免把验收器 bug 当应用问题反复修；失败 detail 同时附带匹配总数、可见数、`nth` 取值和页面可见控件/文字摘要，供人工对照与复现。
- 执行环境：验收 iframe 放在右下角可见的验收小窗里（460px 宽，内部 1280×800 布局后等比缩放；`pointer-events:none` 不拦截用户操作；`aria-hidden` 避免与对话区验收面板重复播报），让用户直接看到应用被自动操作，标题实时显示当前检查项和“通过后才保存版本”。不能 `display:none` 或移出视口：Safari/WebKit 会节流离屏 iframe 的定时器，导致验收超时。沙箱无 `allow-same-origin`、与预览相同的 CSP；注入探针先于应用脚本执行并保存原生 API。隐藏/离屏 iframe 可能暂停 CSS 动画，验收样式仍把动画/过渡归零，避免元素停在 opacity:0 造成误报。页面在后台标签页时，等回到可见再开始下一项检查，避免 Safari 后台定时器节流。
- 人类可读失败文案：`VerifyStep.desc` 保存中文步骤说明（编译/修正提示词要求每步输出，校验丢弃含 `#id`/`.class`/选择器/代码的描述，不参与 `flowSignature`/`coreStepKey`，旧流程可由新输出补全）；探针在旧流程没有 desc 时从 DOM 推导自然名称（如 `#mask` 内的标题“恭喜中奖”→「恭喜中奖」弹窗，按钮文字→「开心收下」按钮），失败 detail、期望/实际摘要、快照红框 label 不显示 CSS 选择器；旧报告由界面基于快照 DOM 转换历史选择器文案。
- 编译期 CSS 定位器校验：从 HTML 的 id/class 属性、`getElementById`/`$()`、`className`/`classList` 与 CSS 提取真实标识，纯 CSS 定位器引用不存在的 id/class 时反馈模型重试一次（例如 `#rec .rec` 修正为 `#recList .rec`）；重试仍不存在时保留流程交给验收与通用检查拦截，避免误伤白屏等残缺页面。
- 生成提示词约定：异步加载数据必须给出可观察加载态（`aria-busy="true"` 或可见“加载中…”），完成/失败后切换内容并清除加载状态；流程断言加载后的最终内容，不断言加载占位。
- 结论与门禁：硬检查（open、存储慢、存储失败、已有数据打开）失败或没有任何流程通过=不可用；硬检查全过且至少一条流程通过=可用（全部流程通过时 ok=true，否则 partial）；服务端按检查项重新计算，不信任客户端自报。修改/修复时按流程来源区分 `existing` 回归流程与 `added` 本次新增流程：新增流程失败可保存 partial，回归流程失败拒绝替换当前版本。`accept` 接受非 blocked 报告并写入 `version_checks`；回滚复制来源流程与结果。
- 人工复核：失败项可标记 `waived`（人工确认没问题后关闭），服务端写入时间并重算 verdict/ok；`computeVerdict`/`hasRegressionFailure` 忽略已关闭失败项，原始失败 detail/错误记录保留不删。人工关闭只属于当前候选/版本，不继承到新版本。界面在失败节点提示“自动验收可能误判”，提供「手动验证」（已保存版本切到预览；未保存候选打开独立沙箱 `CandidatePreviewDialog`，无 `allow-same-origin` + 独立内存存储）与「确认没问题，关闭此项」；硬检查关闭需二次确认。已保存版本通过 `POST /api/projects/:id/versions/:versionId/waive` 只更新 `version_checks.report`（不改不可变 HTML）；尚未保存的候选通过 `accept` 的 `waiveCheckIds` 记录关闭进度，仍有阻断项返回 `saved:false`，全部解除后保存版本并清空 run 错误。
- 失败处理：失败报告先落候选；若失败都是 `target`/`overlay`/`assertion`/`verifier` 且该候选还没试过流程修正，先调用 `reviewAcceptance` 做一次受保护的流程修正（同一候选、不改应用）——只允许在原步骤之间插入操作（如进入订单/看板、reload 后重新点导航、关闭遮挡浮层）和更新定位器，原有每一步操作/输入/断言必须按原顺序作为子序列保留，不能增删/改写断言或流程；模型判断应用确实缺失就原样返回。失败含 `verifier`（疑似验收器定位误判）时不再调用应用修复，直接标记任务需要人工复核；修复候选与上一次失败签名相同（流程 id + 失败码 + 去掉易变页面诊断的失败原因）时也停止自动修复转人工，避免在非应用问题上反复重写。其余不可用候选才进入修复：`repair` 走补丁优先（SEARCH/REPLACE），补丁不可用或校验不过回退一次全量修复；失败项有变化/减少时最多再做 2 个修复候选轮次（失败签名不变则立即停止），仍不可用结束任务，报错含具体失败，当前版本不变。瞬时超时/定位失败的单条流程会在全新 iframe 重跑一次；Safari/WebKit 相关的视口内可见验收小窗和后台暂停规则保持不变。
- 断线与恢复：候选落库；页面关闭后 run 保持 running，下次打开项目由 `pendingCandidate` 自动继续验收；取消/验收器故障（`reject`）结束任务并清理待验收状态。
- 绘制可见性与溢出：`isVisible` 只做几何/样式判断；`expectVisible`/`expectHidden`/`expectText` 进一步用 `paintCheck` 采样文本 Range 行中心点或元素中心点，通过 `elementFromPoint` 判断是否被 `clip-path`、`overflow`、圆角或兄弟元素覆盖；`expectNoOverflow` 检查元素内容是否溢出自身边框并给出可视区域与实际内容尺寸。DOM 存在但未真正绘制时返回 `layout` 失败与自然语言证据（并附加遮挡元素红框/快照），不进入流程修正而直接交应用修复；修复提示词提示优先检查 clip-path/overflow/z-index/定位/旋转几何。流程编译要求轮播、奖池、列表等多项展示至少断言 2–3 个代表性可见条目。
- 定向/分阶段验证：`VerificationReport.incomplete` 标记尚未跑完全部流程的定向报告，服务端按 blocked 处理且 `accept` 拒绝保存或人工关闭。`verifyCandidate` 接收 `focusFlowIds`：always 先跑 open 通用检查，再只跑 focus 流程；focus 失败立即返回不完整报告（跳过其余通用检查和流程），通过后在同一轮补跑剩余检查与全部流程得到完整报告。客户端只在上一轮失败项全是流程时启用 focus，并在修复链最终失败时补跑一次完整验证、用 `POST /api/runs/:id/report` 写回完整报告；普通新生成/修改首轮仍全量验证。
- 人工终止验收：验收小窗、验收面板、预览横幅和 Composer 在验收阶段提供「终止验收」；abort 时立刻销毁所有验收 iframe（并 reject 尚在加载的 iframe ready Promise）结束在途探针命令，客户端验收 Promise 与 abort 竞速立即返回，取消接口去重且无论是否撞上流收尾都立即将 run/待验收候选落为 failed；刷新项目详情前等待取消落库，避免卡片停在 loading。不保存候选、当前版本不变。
- 失败现场快照：已人工关闭的检查打开问题现场为只读状态，显示「人工关闭」徽标与确认时间，仅保留关闭按钮。探针在流程断言失败（同一批次收集全部失败）或动作/报错失败时，克隆当前已渲染 DOM（同步 input/textarea/select/details 当前状态），剔除脚本、事件属性、`javascript:` 链接、iframe/object 和验收探针节点，记录视口尺寸、滚动位置以及问题区域文档坐标，写入 `VerificationCheck.visual`（`html` ≤ 80KB、`highlights` ≤ 8）；通用硬检查失败通过探针 `capture` 指令采集当前页面。红框优先指向页面上的相近可见文案/控件（归一化后按字符相似度查找，仅用于高亮和“期望/实际”提示，不改变断言判定），遮挡同时标目标和遮挡元素，找不到则框整页。服务端 `sanitizeCheckVisual` 与展示前都清洗；界面用 `sandbox=""` 静态 iframe + 严格 CSP + 纯 CSS 聚焦渲染快照并叠加红框/编号，不执行任何脚本、不带 `allow-same-origin`，不引入截图库或 PNG。旧报告无 `visual` 时回退纯文字。DOM 快照不还原 canvas/视频/动画。
- 输入值断言与进度诊断：流程 DSL 增加 `expectValue`（校验输入框值，避免用整页文字断言输入框内容）与 `expectNonEmpty`（检查列表/文本容器里实际显示非空文字，用于“旧数据空白/内容不显示”类条件）；每条流程记录断言进度 `progress{passed,total}` 与紧凑布局诊断 `diagnostics`（目标矩形、遮挡元素、祖先/目标关键 `clip-path`/`overflow`/`transform`/`z-index`），供条件进度与修复模型使用；`conditionOnly` 模式只跑反馈条件，用于修改前确认当前版本不满足
- 加载不可用与前置阻塞：`boot` 等待可见加载态（`aria-busy`/加载中/请稍候等）结束，超时仍不结束判「页面一直停留在加载中」并不再跑后续流程（生成跳过流程的「未执行」占位以防人工关闭后误判通过）。流程步骤可标 `phase:"setup"` 表示创建测试数据的前置步骤；前置失败后 runner 记录失败能力签名（忽略输入值/期望文案），共享同一前置的后续流程标 `skipped` + `blockedBy`，界面显示「未执行（前置阻塞）」，不重复触发修复。
- 人工验证兜底：自动验收不可靠，不能作为能否保存的唯一标准；只要某轮产生了未保存候选，用户随时可以接管。对话执行卡片头部提供常驻「人工验证」入口，验收小窗/面板/预览横幅的「人工验证」按钮在全量/定向验收与修复生成等待期间都可用（点击时携带检查快照，修复等待中点击会中止在途修复模型保存上一候选）；自动修复耗尽/被停止/刷新后，失败运行卡片依据服务端最新候选元数据持续提供「人工验证并保存」，支持 n 轮对话后回来补救（已有更新版本时保存前提示将创建新版本并设为当前版本）。点击后把最新候选保存为「人工验证中」版本（`manual.state=pending`，verdict 统一 `partial`/`ok:false`，保留自动失败/未执行流程证据，不伪装通过）；打开失败/硬检查失败时保存前二次确认，流程失败直接进入。预览横幅走查后点「确认正常」等价于全部人工关闭（失败/未执行流程及失败硬检查写入 `waived` 和「人工验证确认正常」，结论 passed）。验收中途停止会保存部分检查结果（`stopped:true`），仍可作为下一轮工作草稿。
- 验收的边界：只证明需求/计划里写明且被编译成流程的行为，不证明所有边界；因此还要用故障注入样本验证验收器能拦住坏结果、用真实模型多次运行统计通过率，而不是只靠一份通过报告。

## 生成提示词硬约束
1. 只输出一个完整 HTML，CSS/JS 内联，不引用外部资源
2. 数据只用 `await window.appStorage.get(key)` / `set(key, value)`，禁用 localStorage
3. 修改时沿用原数据键并兼容旧数据
4. 适配手机屏幕，处理空状态
5. 首次生成时每完成一个计划步骤输出一行 `<!--STEP:n-->` 进度标记（存储前移除，漏标不影响校验）
6. 单文件应用没有多页面：`<a>` 的 href 禁止指向站内路径（如 `/about.html`），页面切换用视图切换或页内锚点；占位交互用按钮；外链才用 `href="https://…" target="_blank" rel="noopener noreferrer"`
7. 稳定性：先同步渲染完整界面再异步读数据（禁止脚本顶层 `await`），读取加 try/catch 并在空值/格式不符时用默认值；禁止 eval/new Function；脚本放在 body 末尾并确保访问的元素已存在。验收会实际执行这些行为，提示词只是第一道预防。

## 预览与安全
- `srcdoc` + `sandbox="allow-scripts allow-forms allow-modals"`（无 `allow-same-origin`）
- 渲染时注入数据桥接、错误捕获脚本和 CSP（禁止外部请求）
- 父页面校验 `event.source`；项目 ID 取自父页面；限制单条数据大小
- 自动验收使用同样的 sandbox/CSP，但 `appStorage` 换成父页面内存存储，不读写真实项目数据；探针先于应用脚本注入并保存原生 API
- 捕获到报错时显示“一键修复”，修复候选同样通过验收后才成为当前版本；空白检测等运行时报错只作为预览兜底，不替代验收门禁

## 限流
每访客每天 20 次模型调用，每 IP 40 次，全站 200 次；同一访客同时 1 个任务；输入最长 2000 字。
IP 取自反向代理的 `X-Forwarded-For`。调用前先写 `usage_log`（重试也计），返回后补 token 和耗时。
