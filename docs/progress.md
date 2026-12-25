# 开发计划与进度

截止：2026-12-23 17:00（北京时间），目标 12:00 前提交。

## 面试反馈响应与文档重写（dev，2026-12-25）
- 背景：面试官对基线版本（main，2026-12-23 部署）复测反馈三条——① 2048 首次生成报错、一键修复后才可用；② 待办清单预览空白、反馈修改后仍不可用；③ 要求提升生成稳定性，确保生成后可正常交互、可持续修改。要求文档突出「基线后改了什么、做了什么方案调整」。
- 排查结论（git 一手证据）：基线 main **没有 `lib/verify/` 目录**（`git ls-tree main --name-only lib/verify/` 为空），只有静态校验 + 手动一键修复——运行时错误/白屏能过静态校验直接入库，修改无回归验证，三条反馈均由此解释。dev 上 28 个提交（候选/版本分离 + 浏览器验收、验收器治理、修复收敛、三态反馈路由、设计基座 + 规格、验收辅助化语义）即针对该反馈的系统性方案调整，与反馈逐条对应：
  - ①② → 候选/版本分离 + 浏览器沙箱自动验收（打开不报错、有可见内容、存储慢/失败仍可用、带已有数据打开 + 按验收标准执行真实输入/点击/刷新/断言），不可用候选不成为版本；操作期崩溃由探针 `error`/`unhandledrejection` 监听 + 每步操作后检查（`app-error` 失败码）点出（`4a8245a`/`9583283` 已有，本轮排查确认无需补代码）。
  - ② → 自动验证辅助化 + 人工回归清单：可用即保存，只有确认不可用（复跑确认）才阻断并走修复阶梯；验收器治理四层防误判（不因误报拒掉/改坏可用页面）。
  - ③ → 三态反馈路由（不再修改前跑基线）+ 修改全量回归 + 修复收敛机制（失败码/尝试账本/增强模型/预算，评测基线 72.2% 指明边界）+ 视觉交互设计基座与页面规格（首次生成质量前置）。
- 本轮动作：排查确认 probe 错误捕获已齐备，**无需代码改动**；重写 `docs/dev-vs-main.md` 到 28 提交现状（+20,656/−1,016 行、99 文件、12-23 10:02 → 12-25 14:15），新增副题「即：面试反馈响应记录」，补最近 8 个提交覆盖并修订被改写的旧语义（三级结论/回归保护/条件门禁/终止验收）；`README.md` 核对为 dev 口径无需改动；笔试文档（仓库外）附说明按「基线 → 现在」结构重写。
- 验证：用户在测试环境已对面试官用例手工复测（本轮不重复真实模型复现）；文档全部数字/提交哈希/文件统计与 `git log`/`git diff --shortstat` 逐项核对一致。
- 部署状态：按用户决定暂不合并 dev→main、不部署线上；生产环境仍为基线版本，合并/部署前需 L2 全量 + 真实模型复评（见 `docs/dev-vs-main.md` 差距 6）。



| 步骤 | 内容 | 预计 | 检查点 | 状态 |
|---|---|---|---|---|
| 1 | 空项目部署、服务器实测模型接口 | 1h | 线上能打开，模型能返回 | 已通过 |
| 2 | SQLite、匿名身份、项目接口 | 1h | 刷新后项目还在 | 代码完成，本地接口实测通过；待服务器验证 |
| 3 | 模型适配、流式生成、校验与重试、预览 | 2.5h | 生成可用的记账应用 | 代码完成，模拟模型下通过；待服务器用真实模型验证 |
| 4 | 版本、回滚、对话修改 | 1.5h | 改版后能退回 | 代码完成，本地模拟模型实测通过（修改、历史版本查看、回滚、回滚后再修改）；待服务器用真实模型验证 |
| 5 | 应用数据桥接 | 1h | 改版后数据还在 | 代码完成，真实浏览器端到端实测通过（postMessage 读写、跨版本/回滚/刷新后数据保留）；待服务器验证 |
| 6 | 计划确认、步骤展示、停止 | 1h | 能中断且不坏版本 | 代码完成，真实浏览器端到端实测通过（计划生成/编辑确认、步骤展示、停止不产生版本、重启清理遗留任务）；待服务器验证 |
| 7 | 一键修复、预置项目、限流、用量记录 | 2h | 超限有提示 | 全部完成，本地浏览器实测通过（报错捕获一键修复、3 个预置项目各自独立副本、限流与用量记录此前已实现）；待服务器验证 |
| 交付 | 5 条示例测试、README、录屏 | 上午 | 链接和仓库可公开访问 | README 与模拟模型 e2e 已完成；真实模型（deepseek-flash）5 条示例实测 5/5 成功（含 1 次自动重试），修改/回滚/数据保留验证通过；线上部署验证通过；待录屏 |

落后时依次砍：录屏、一键修复、计划确认。限流和数据桥接不能砍。

## 移除专用「终止验收」按钮（dev，2026-12-25）
- 背景：自动验证已降级为辅助（可用即保存、流程失败进待人工回归），专用「终止验收」按钮的实际行为却是取消整个任务并把候选落为 failed、当前版本不变，与「辅助、可用即保存」语义冲突，且在验收小窗、验收面板、预览横幅、Composer 四处重复；小窗徽标仍残留旧文案「通过后才保存版本」。
- 改动：
  - 移除 `lib/verify/runner.ts` 验收小窗、`components/workspace/VerificationPanel.tsx`、`PreviewPane.tsx` 的专用「终止验收」按钮及 `onStop`/`onStopVerification` 透传（`RunBlock.tsx`、`Thread.tsx`、`Workspace.tsx`）；验收小窗徽标改为「自动验证辅助 · 可用即保存」。
  - 验收/修复期间统一用 Composer 的「停止生成」按钮取消任务（保留原 abort/取消/草稿落库逻辑）；「人工验证」接管入口保留。
  - 顺带移除 `canStartManualVerify` 在渲染期读取 `activeCandidateRef`（修复 `react-hooks/refs` lint 错误），按钮可见性由 `liveVerification.status` 决定，点击后 `requestManualVerify` 仍校验候选是否存在。
- 测试与验证：`scripts/e2e/verify.py` 的 `manual-stop` 与 `scripts/e2e/phase2.py` 的 `working-draft` 改为点击 Composer「停止生成」；`npx tsc --noEmit`、`pnpm lint`、`pnpm run build`、`pnpm test:unit`（95 单测 + 6 probe fixture）全过；定向 e2e：verify.manual-stop 与 phase2 的 working-draft / manual-verification / runtime-recovery / runtime-recovery-true-bug / failed-run-manual-fallback 共 6/6 通过；未跑全量 e2e。
- 文档同步：`docs/design.md`（取消验收说明改为 Composer 停止按钮）、`README.md`（verify 场景说明）。

## 生成页面的视觉交互设计与实现规格（dev，2026-12-25）
- 背景：真实模型生成的页面在视觉交互与功能稳定性上依赖模型自由发挥；结合 GitHub/业界调研（app.build 环境脚手架、Anthropic harness 生成/评估分离与四条设计评分、Wix 确定性校验、bolt.diy/dyad/make-real/gpt-engineer 提示与示例结构、v0/Lovable 设计约束、Open Props/Radix Colors/Material 3/Apple HIG/WAI-ARIA APG/Ant Design 交互规范），以及 dev 最新「自动验收降级为辅助、可用即保存」语义（生成阶段首次质量与确定性检查更关键），落地视觉交互基座 + 生成前共享规格。
- 实现：
  - 视觉交互设计基座 `lib/agent/designBase.ts`：内联 CSS（约 9KB 未压缩：reset、语义色/间距/字号/圆角/阴影/动效 token、按钮/表单/卡片/列表/空态/骨架/spinner/toast/dialog/tabs，含 hover/active/focus-visible/disabled、44px 触控、reduced-motion、safe-area）+ `window.atomsUI` 运行时（约 3KB：`toast`、`confirm`（原生 dialog，ESC/遮罩取消、焦点归还）、`setBusy`）+ 给模型的指南 `DESIGN_BASE_GUIDE`。`ensureDesignBase` 幂等注入 `<head>` 开头（模型样式前，并补 viewport），`stripDesignBase` 在验收流程编译前剥离基座避免类名干扰 `cssSelectorIssues`，`hasDesignBase` 判断；`ATOMS_DESIGN_BASE=off` 可关闭。
  - 页面实现规格：`lib/agent/specFormat.ts`（类型、解析清洗、提示词片段、契约检查）与 `lib/agent/spec.ts`（`buildGenerationSpec`：生成前默认模型小调用 `maxTokens=1400`，照常计费/限流/预算/可停止，失败重试一次后降级 null 不阻断；规格含 views/data/controls/states/interactions/design；`controls` 只列页面唯一静态控件，列表行内重复操作放 interactions 描述）。
  - 生成 Prompt `lib/agent/generate.ts`：步骤标记协议置顶并在参考骨架中示范标记位置；结构为输出要求 / 工程稳定性（单一 state + render、事件委托、加载态 finally 清除、输入转义）/ 视觉交互设计规范 / 基座指南 / 功能完整性 / 输出前自查 / 约 70 行骨架示例 / 规格 JSON；建议完整优先 ≤800 行；接收 spec 做契约校验。modify/fix/repair Prompt 保持原样。
  - 静态校验 `validate.ts`/`attribution.ts`：新增 `duplicate-id`（只匹配真正 id 属性，不误匹配 `data-id`/`aria-controls`）与 `spec-missing`（控件 id / 数据键缺失）；两者属提示性检查：首次带问题清单走整体重试一次，重试后仍只剩提示项时保留可用页面并发出提示，不阻断生成。
  - 接线：`acceptance.ts` 生成模式附规格并优先使用规格控件 id/文案；`runs` 路由生成前构建 spec、验收编译前剥离基座、保存前注入基座（generate 强制；modify/fix/repair 仅源 HTML 已有基座时保留/恢复，历史旧版本不回填）、`candidates.spec` 惰性列保存 JSON；`repair` 路由同样保留基座与 spec；`llm.ts` 支持可选 `maxTokens`；`impact.mjs` 映射更新；`bench-gen.mjs` 对本地 keep-alive 复用偶发 ECONNRESET 增加重试。
- 真实模型冒烟发现并修复（deepseek-flash，5 条示例，模型配置不变）：
  - 首版 `duplicate-id` 正则把 `data-id="habit-manager"` 等当作 id，导致 2 个场景多一轮全量重试（多约 55k tokens）；收窄属性边界后 5/5 单轮生成通过。
  - 规格把每行删除按钮列为固定 id，模型用 data-action 动态渲染，导致「记账」合同检查失败；已明确规格/生成 Prompt 对重复控件的处理，并把契约缺失改为重试后降级保留页面（新增 `spec-missing-advisory` 场景）。
  - 长 Prompt 下步骤标记合规下降（2–3/5）；协议置顶并在骨架示范标记后，最后一次真实运行的 5 个生成产物均带步骤标记（含 `<!--STEP:DONE-->`）。
  - 完整真实 bench：5/5 成功（单轮生成、浏览器验收通过），158,699 tokens / 195.2s（旧基线 31,005 tokens / 86.5s）；生成 HTML 383–889 行、均使用基座类与 `atomsUI`；验收流程编译在 3 个场景各重试 1 次。成本与耗时明显上升，是后续要压缩 Prompt/基座体积或按需开关的取舍。
- 验证：
  - `pnpm test:unit` 95 单测 + 6 探针 fixture 全过（新增 `test-design-base.mjs`、`test-spec.mjs` 与 validate 用例）；`pnpm lint`、`npx tsc --noEmit`、`pnpm run build` 通过。
  - e2e：`features` 新增 `design-base-contract`、`spec-missing-retry`、`spec-degrade`、`spec-missing-advisory`（共 9 场景）；此前一轮 features 9/9、flows 2/2、steps 7/7、verify 22/22、phase2 18/18、publish 2/2、versions 1/1、a11y 1/1 全过（合计 62 场景）。最后一轮小改（id 边界正则、步骤标记提示）后只重跑单测/构建与真实冒烟，未重跑全量 e2e（由用户手工验证）。
  - 真实模型：完整 bench 5/5 成功；最后一次 bench 在中断前已完成 4/5 场景成功，5 个生成产物都带步骤标记。
- 遗留/注意：全量 L2 与视觉手工走查由用户执行；真实生成成本/耗时显著增加（158.7k tokens / 195.2s vs 31k / 86.5s），后续可压缩 Prompt 与基座体积、评估仅首版注入基座或按需开启；历史旧版本不回填基座；`ATOMS_SPEC=off` / `ATOMS_DESIGN_BASE=off` 可快速降级。

## 自动验证降级为辅助 + 人工回归清单 + 失败复现/运行时恢复（dev，2026-12-25）
- 决策：n 轮对话修复与自动验收可靠性复盘后，产品原则改为“自动验证只做辅助，只有确认页面不可用才禁止生成新版本，其他问题保存后交用户手动回归”；人工确认不强制，人工验证兜底保留（自动误判不可用时的强确认 override）；删除修改前条件基线门禁；流程失败不再自动改应用，只有不可用候选走有界修复重试。
- 新判定/保存语义：
  - `lib/verify/spec.ts`：新增 `isUsabilityCheck`/`usabilityFailure`/`isPendingCheck`/`issueKindForCheck`/`flowLintWarnings`；`blocked` 只保留给 `open`/`existing-data` 失败；`slow-storage`/`storage-error`、流程失败、回归失败、`incomplete` 都保存为 `partial`；无数据时 `existing-data` 跳过不算待确认；新增 `flaky`/`issueKind`/`recovery` 字段与清洗；`applyWaivers` 支持未执行流程并以「人工回归确认正常」留痕。
  - `app/api/runs/[id]/accept/route.ts`：可用报告一律保存并返回 `pendingCount`；仅可用性失败返回 422（人工二次确认 waive 后仍可保存，保留未执行流程占位）；modify/fix 自动标记历史遗留；`repair` 路由改为只接受可用性失败（`blocked`）候选，按原候选阶梯做有界修复。
  - 修改流程：`components/Workspace.tsx` 删除条件基线与辨别力重试循环；`/api/runs/:id/condition` 变为兼容接口；`/api/projects/:id/runs` 不再要求 `baseline_report`；`feedback-conditions` 条件编译只作文档化的修改后辅助核对；`accept` 移除条件改善/新破坏/回归门禁分支。
- A 降低误报与问题清单可信度：
  - 可用性检查（open/existing-data）失败在全新 iframe 复跑一次，连续两次失败才确认不可用。
  - 流程失败（target/overlay/assertion/timeout/verifier）先在全新 iframe 复跑：两次都失败才算稳定；第二次通过则跑第三次分辨偶发通过/失败并标 `flaky`；`issueKind` 自动归类（usability/app/flow/flaky/risk/infra）；`flowLintWarnings` 静态疑点提示；`pnpm test:unit` 补充判定、清洗与 lint 用例。
- B 运行时观察-恢复：
  - 新增 `app/api/runs/[id]/recover/route.ts` 与 `lib/agent/acceptance.ts` 的 `suggestRecoveryActions`（提示词 `运行时恢复助手`）：根据失败步骤、冻结断言与当前页面可见状态，只允许生成插入失败步骤前的 click/fill/select/press/reload（服务端逐步校验、拒绝任何 expect 断言/改写，最多 3 步）。
  - `lib/verify/runner.ts`：流程稳定失败后最多 2 轮恢复，从干净 iframe 重放恢复后的流程；成功标 `recovery.applied` 并尝试结束；仍失败保留 `recovery.attempted` 与原因并继续作为人工回归问题；断言始终冻结。
- 用户人工回归体验：
  - 可用版本直接保存并弹出提示；预览横幅（`data-manual-regression`）展示待人工回归数量、「确认全部正常」（一次 waive 当前版本全部待回归项，`data-confirm-all-issues`）、「发现问题，继续修改」和逐项确认；失败节点展示自动归类标签、`偶发通过`/`已自动恢复` 状态；失败/未执行项可由用户关闭，版本原地变 passed 且不改不可变 HTML；人工验证 pending 与失败卡片人工保存兜底保持。
  - 修复头部待人工回归横幅交互/布局：文案与主操作分离（`min-w` 保底 + 按钮组换行），逐项确认 chips 单独一行并支持长文案换行，避免待确认项多时文案被按钮挤压成竖排；verify `partial-pass` 增加文本宽度/横幅高度布局断言。
- 测试与文档：
  - 80 个单元测试 + 6 个 probe fixture 全过；`pnpm lint`/`npx tsc --noEmit`/`pnpm run build` 通过。
  - e2e 全部 58 个场景通过（更新旧断言为“可用即保存 + 待人工回归”语义）：phase2 18/18（含 runtime-recovery 与 runtime-recovery-true-bug 新场景，267.6s）、verify 22/22（300.2s）、flows 2/2、steps 7/7、features 5/5、a11y 1/1、publish 2/2、versions 1/1。
  - 文档同步 `docs/design.md`、`README.md`（测试计数更新为 80 单测 + 6 fixture）、本进度记录。

## 反馈三态路由、溢出断言与执行卡片人工验证入口（dev，2026-12-25，项目 0b567eef 按钮样式反馈复盘）
- 现象：项目 0b567eef「我的购物车 删除按钮宽度不够、文字超出边框」连续 5 次 modify 都失败，没有进入过一次代码修改，用户被反复追问或告知「当前版本已经满足」；实际 CSS bug 是 `.qty button{width:26px;height:26px}` 覆盖了 `.btn.danger`，删除按钮文字溢出（实测可视 24×24、内容需 27×38）
- 根因：反馈条件闭环强制先编译客观条件并跑基线，但旧 DSL 只有可见性/文字/数量/值/非空，没有样式/几何溢出断言；视觉样式反馈要么被判定不可核对而追问，要么编成「删除按钮可见」的弱条件（当前版本本来就满足）被条件门禁拒绝；追问没有次数上限，基线已满足/无法完成也直接结束
- 修复：
  - `lib/agent/acceptance.ts`：反馈编译改为三态路由 `condition`（可核对条件）/`direct`（具体但无法自动核对，跳过基线直接修改）/`clarify`（信息不足，仅问一次）；已追问过的用户补充禁止再追问，编不出条件/输出非法时降级 direct；条件在当前版本已满足时支持带上下文的一次辨别力重试
  - `lib/db.ts`/`lib/runs.ts`：`feedback_conditions` 惰性新增 `mode`/`direct_summary` 列与 `updateFeedbackConditionFlows`/`setFeedbackConditionDirect`
  - 服务端：`feedback-conditions` 按当前版本之后是否已有未解决追问/满足/无法核对决定 `allowClarify`，支持 direct 条件；`/api/runs/:id/condition` 基线已满足做辨别力重试（新条件区分度不足/重试失败转 direct），基线无法核对或客户端基线验收异常（`fallbackDirect`）同样转 direct；`runs`/`repair` 支持 direct 上下文并保留已有功能回归检查；`accept` 新增 direct 保存分支（无新破坏即保存、历史失败不阻塞、标注请人工预览确认）；`lib/agent/context.ts` 新增 `formatDirectModificationContext`
  - `components/Workspace.tsx`：`runModifyWithCondition` 支持 direct 直达、基线已满足辨别重试/重新基线循环与自动转 direct；`resolveCandidate` 支持 direct 候选按新破坏门禁保存
  - 新断言 `expectNoOverflow`：`lib/verify/spec.ts` 步骤/校验/签名/描述、`lib/verify/probe.ts` 以 `scrollWidth/scrollHeight <= clientWidth/clientHeight + 1px` 检查溢出并输出可视/实际尺寸；验收与条件编译提示词补充该步骤及「文字超出边框/溢出/裁切」映射
  - 人工验证 UI：`components/workspace/Thread.tsx` 将 `onStartManualVerify` 透传给 live 执行卡片，`RunBlock.tsx` 卡片头部在运行且存在可接管候选时显示常驻「人工验证」按钮（`data-manual-verify-card`），移除卡片内验收面板的重复运行中按钮
  - 测试：`scripts/test-verify.mjs` 新增 `expectNoOverflow` 校验/描述用例；`scripts/e2e/probe_fixture.py` 新增 `no-overflow-assertion`；`scripts/mock-llm.mjs` 新增直接视觉/基线满足/条件辨别/溢出/追问场景；`scripts/e2e/phase2.py` 新增 `direct-visual-modify`、`baseline-satisfied-refine-direct`、`condition-discriminating-refine`、`clarify-once-then-direct`、`overflow-condition-fix`，并让 `manual-verification` 点击执行卡片常驻入口
- 验证：`pnpm test:unit`（78 单测 + 6 probe fixture）、`pnpm lint`、`npx tsc --noEmit`、`pnpm run build` 全过；真实项目 0b567eef v1 HTML 重放：未修复时 `expectNoOverflow` 返回「「删除」按钮里的文字或内容超出边界（内容溢出）」（可视区域 24×24px，内容实际需要 27×38px），补 `.qty .btn.danger{width:auto;height:auto}` 后通过；e2e phase2 18/18（340.5s）、flows 2/2、steps 7/7、verify 22/22、a11y 1/1 全过；未跑 features/publish/versions

## n 轮对话修复的人工验证兜底流程（dev，2026-12-24，生产案例 0f00a6a7）
- 背景/现象：眼镜商城生产案例二次修改反馈条件「下单后购物车合计归零」时，3 个修复候选都被自动验收判失败，候选实际已修复（快照出现 `.bar.none{display:none !important}`）仍无法保存；同时「人工验证」按钮出现后点击无反应，二次修改（通常只涉及一项反馈条件）基本无法进入人工验证。
- 根因：
  1. 定向验证（`focusFlowIds`）只跑 open + 上轮失败流程；`manualVerifyBlockReason` 对 modify/fix 要求所有非历史已有流程都有通过检查，导致修复链中人工验证一直不可用
  2. 修复生成等待期间 `liveVerification.status=running` 且 `activeCandidateRef` 仍指向上一个失败候选，按钮可见，但 `verifyAbort.current` 已置空，点击只写入的 `manualRequestRef` 被下一轮候选清空；服务端 `repair` 已把候选标为 failed，原 `manual-accept` 只接受 pending + running；小窗浮动按钮与 React ref 还存在检查快照竞态
- 修复（人工验证成为独立兜底通道，自动验收不再单独决定能否保存）：
  - `lib/verify/spec.ts`：`buildManualPendingReport` 支持任意/空检查（running 转 skipped，未跑流程补未执行占位），`manual.state=pending` 的 verdict 统一为 partial/ok:false，保留自动失败证据；`applyManualConfirmation` 仍等价全部人工关闭（含失败硬检查）；`manualVerifyBlockReason` 改为仅作提示
  - `app/api/runs/[id]/manual-accept`：接受指定/最新候选（pending 或 failed，要求是该 run 最新候选），run 为 running 时先中止在途模型/修复调用再保存，failed 可直接保存，succeeded 幂等返回；`lib/runs.ts` 新增 `abortActiveRun`/`getVersionByRunId`，`failRun` 只更新 running 任务，防止迟到修复异常覆盖人工保存结果；`repair` 保存新候选前检查 abort
  - `lib/verify/runner.ts`：`onManualVerify(checks)` 携带点击时检查快照，浮动按钮始终可接管；`components/Workspace.tsx`：移除人工验证的自动检查门禁，存在未保存候选即可点击；全量/定向验收中点击立即 abort 并保存快照检查；修复等待中点击保存上一候选（等待保存结果与修复流竞速，成功则终止整条修复链）；失败运行卡片依据 `getProject` 返回的 `latestCandidate` 元数据提供「人工验证并保存」，刷新与多轮对话后仍可用，已有更新版本/硬检查失败时保存前确认；`candidate` 接口补充 flows/attempt/status/baseVersionId
  - `components/workspace/{RunBlock,Thread}.tsx`：失败运行卡片新增「人工验证并保存」按钮与保存中状态；修复最终失败文案提示可人工保存
  - 测试：`scripts/test-verify.mjs` 新增空检查/硬检查失败/未执行流程的人工 pending 与确认用例；`scripts/mock-llm.mjs` 增加慢速修复流；`scripts/e2e/phase2.py` 新增 `focused-manual-verify`（定向验收期间人工验证，缺失回归流程补未执行占位）、`repair-wait-manual-verify`（修复等待期间保存并中止在途修复，迟到结果不覆盖）、`failed-run-manual-fallback`（失败后刷新仍可保存、已有版本提示），更新 `stuck-loading`（自动判不可用但仍可确认后人工验证兜底）
- 验证：`pnpm test:unit`（77 单测 + 5 probe fixture）、`pnpm lint`、`npx tsc --noEmit`、`pnpm run build` 全过；e2e 实测 phase2 13/13（293.3s）、verify 22/22（369.2s）、flows 2/2、steps 7/7、a11y 1/1，共 45 个场景全过；未跑 features/publish/versions 套件

## 测试门禁成本评估与分级回归（dev，2026-12-24）
- 背景：e2e 长到 8 套 50 场景（全量实测约 12 分钟），选择只有 unit/全量/手拼参数；回放最近 21 个提交，80% 在 `--changed` 映射下触发全量（`Workspace.tsx`、`mock-llm.mjs`、`runs` 等都在"公共核心→全量"桶），"按改动选测"对典型提交形同虚设；且此前没有任何持久化的测试耗时日志
- 完成：
  - 计时落盘：`common.py` 每个场景耗时写入结果 payload（`durations`/`sec`）；`run.mjs` 每次运行把构建耗时与各脚本/场景耗时追加写 `.next/e2e-timing-history.json`（保留最近 20 次）
  - 分级门禁 `--level 1|2`：L1=按改动选测 + 规模/核心提示（命中公共核心或改动 >500 行提示建议 L2）；L2=全量门禁；`package.json` 新增 `test:e2e:l1`/`test:e2e:l2` 别名
  - 映射细化：`Workspace.tsx`、`workspace/types.ts` 从全量降为 flows/verify/phase2/a11y 全场景 + 其余 smoke；回放全量占比 80%→62%（13/21），剩余全量全部是真正全局文件（mock-llm 6 次、runs.ts/route 4 次、projects.ts 2 次、package.json 1 次），不再降级
  - git hook 门禁：`scripts/git-hooks/pre-commit`（L0 unit）+ `pre-push`（L1，与 upstream 比较）+ `scripts/install-hooks.sh` 安装器（已安装）
  - 文档：`docs/testing-gates.md`（成本画像 + 四级门禁 + 回放验证 + smoke 审视 + 后续演进）；AGENTS.md 约定"合并 main / 部署前必须 L2、部署后建议 L3 真模冒烟"；README 同步分级表与钩子说明
- 实测数据（L2 全量 50 场景全过，2026-12-24）：
  - L2 = 场景 708s + 构建 3.4s（温缓存）≈ 11.9 分钟；verify 370s + phase2 223s = **84%**；11 个 >20s 场景合计 418s（59%），全是"多轮修复/验收循环"类
  - smoke 9 场景 140s；L1 实测推算：features 改动 ~2.4min、publish ~2.7min、外壳（Workspace.tsx）改动 ~11min ≈ 全量
  - 诚实结论：映射细化对"外壳类提交"几乎不省时间（verify+phase2 在其桶内）；时间收益在非核心改动 4–5x 提速、文档免跑、全量移到合并/部署门禁；更大的杠杆是拆分 verify 脚本与场景级映射（已记入后续演进，暂不做）
- 验证：`node --check`/`py_compile`/`bash -n` 全过；`--list` 三级路径实测（全量解析 / 定向 44 场景 / 免跑提示）；L2 全量 50/50 通过且计时历史成功落盘；钩子已安装
- 遗留：冷构建耗时未实测（量级 30–60s）；steps/versions/phase2 无 smoke 兜底的不对称已知但本轮不改测试内容；数据驱动调级需先积累"L1 通过但 L2 失败"的逃逸案例

## 阶段二反馈条件闭环落地补记与文档同步（dev，2026-12-24）
- 背景：`9583283`（19:27，提交名 `feat: project init`，实际为 feat/repair-convergence 整批落地：57 文件 +5,935/−1,740）把反馈条件闭环（阶段二）带入 dev，此前没有独立条目，「用户反馈多轮收敛」基线条目的「未开始阶段二代码修改」已过期。本次补记，并同步 README（场景数 46→50、单测数、修改流程改为反馈条件闭环描述、评测小节补充阶段二状态）与新增 `docs/dev-vs-main.md`（dev 相对 main 变更总结）。
- 条件先于代码：`POST /api/projects/:id/feedback-conditions` 把修改要求编译成浏览器可核对的目标条件（`source=requested`，断言冻结）→ 客户端在当前版本跑基线 → `POST /api/runs/:id/condition` 确认不满足才允许生成；无法自动核对/信息不足时停下问一个具体问题，不改代码。
- 候选阶梯与预算：候选 0 默认模型最小补丁（响应先给根因/依据）→ 候选 1 单独诊断后重写组件 → 候选 2 换实现+增强模型（`LLM_ESCALATION_MODEL`，DeepSeek 接口默认 `deepseek-v4-pro`，off/none 可关闭）；每轮最多 3 个候选 + `MAX_RUN_TOKENS`（默认 200,000）累计预算，超限停止并说明。
- 尝试账本（`lib/agent/context.ts`）：`candidates` 表新增 attempt/tier/strategy/diagnosis/outcome/model/base_version_id/parent_candidate_id/condition_id 字段（旧库惰性加列）；修复上下文只带最近 5 次尝试摘要（条件进度、根因假设、策略、模型档位、改动摘要、未满足项），不带完整历史 HTML，并提示不重复已失败改法。
- 保存规则：目标条件可量化改善（进度子项增加或完成）且无新破坏才保存；基础版本已失败的历史遗留项不阻塞、不触发自动修复并标记；无改善/新破坏丢弃；部分改善明确标注。
- 工作草稿：验收中停止的候选保留部分检查结果（`stopped:true`）作为下一轮草稿（`continueRunId` + 改动摘要），可放弃（`POST /api/projects/:id/draft/discard`）。
- 人工验证：`POST /api/runs/:id/manual-accept` + `POST /api/projects/:id/versions/:versionId/manual-confirm`——候选可用时保存为「人工验证中」版本，走查后「确认正常」等价全部人工关闭。
- 同批落地且已有分支条目：图书管理案例修复（占位脚本/加载拦截/前置阻塞/人工验证）、验收 label 定位修复、e2e 分层选测。
- 验证：phase2 10 个场景全过（图书管理条目录）；本次文档同步为纯文档改动，按 impact 规则跳过 e2e；`pnpm test:unit` 实测 76 单测 + 5 probe fixture 全过。
- 遗留：阶段二机制落地后尚未重跑真实模型评测（72.2% 基线为阶段一对照，供下次评测对比净收益）。

## 占位脚本校验误查看板 todo 键与整体重试（dev，2026-12-24，项目 f22edf65 生成失败复盘）
- 现象：项目 f22edf65「做一个任务看板，卡片可在三列之间拖动」两次初始化生成均在步骤 2「实现卡片数据模型与渲染」报「脚本为空、只有注释或包含占位省略」，每次经历首次生成 → 补丁 → 全量重试，共 6 次模型调用、47,438 tokens 全部失败
- 根因：
  1. `lib/agent/validate.ts` 占位正则 `TODO\s*[:：]` 不区分大小写且扫描整段脚本，命中了正常列映射代码 `var COLUMN_LABEL = { todo:'待办', doing:'进行中', done:'已完成' }` 的对象键 `todo:`；复现输出脚本 10,779 字符、可执行代码 10,726 字符，唯一命中即 `todo:`，属于静态校验误报
  2. `lib/agent/attribution.ts` 的 `placeholder-script` 关键词含「数据」，把整份文档级问题错误归属到含「数据」的步骤 2；重试文案只有笼统的「脚本为空、只有注释或包含占位省略」，补丁与全量重试不知道命中片段，重新生成仍自然使用 `todo:` 键
- 修复：
  - `lib/agent/validate.ts`：新增轻量脚本扫描（跳过字符串/模板字面量/正则字面量，区分注释和可执行代码），占位短语只在注释中匹配（`TODO` 不再命中对象键、字符串和界面文案）；空脚本按去掉注释后的可执行代码判断；问题文案区分「脚本中有占位省略注释（命中片段）」与「脚本为空或只有注释」
  - `lib/agent/attribution.ts`：`placeholder-script` 归属规则改为空数组，与 `syntax`/`truncated` 一样按整份文档整体重试，不再误标某个计划步骤
  - 测试：`scripts/test-validate.mjs` 新增看板 `{ todo: '待办' }`、字符串/模板字面量/UI 文案不误报和注释内 TODO/待实现/此处省略仍拦截用例，原占位用例校验命中片段与空脚本区分文案；`scripts/test-attribution.mjs` 新增 `placeholder-script` 不归属单一步骤用例
- 验证：
  - `pnpm test:unit`（单测 + 5 个 probe fixture）、`pnpm lint`、`npx tsc --noEmit` 全过
  - 用同提示词复现的 16,816 字符看板输出重放新 `findProblems` 返回 0 个问题（修复前唯一问题为 `placeholder-script`）
  - 受影响 e2e 全过：flows 2、steps 7、verify 22、phase2 10，共 41 个场景（`phase2.placeholder-script` 3.6s）；未跑 publish/versions/a11y 套件

## 图书管理案例：前置阻塞、加载不可用、人工验证与占位脚本治理（feat/repair-convergence，2026-12-24）
- 案例根因：项目 65f0b166 的候选 HTML 脚本只有占位注释（`/* ... 后续均由分步注释分段 ... */`），列表容器一直 `aria-busy="true"` 显示「加载中…」，新增图书点击无效；原编译的 6 条流程每条都重复“创建图书”前置，`add-book` 失败后编辑/删除/搜索/全量流程级联报错并等待超时；自检只有「终止验收」，无法先保存版本人工走查；中途停止后候选 `report` 为空。
- 修复：
  - 静态校验 `lib/agent/validate.ts`：拦截空脚本、仅注释脚本与占位省略写法（新增 `placeholder-script`），走生成重试；生成提示词禁止占位代码并强调加载态必须清除。
  - 加载不可用与短路 `lib/verify/probe.ts`、`runner.ts`：探针快照返回当前 loading 指示，`boot` 最多等 4.5 秒，加载态不结束直接判「页面一直停留在加载中」；打开检查失败时跳过后续通用检查和流程，但仍为流程生成「未执行」占位，避免人工关闭打开检查后误判通过。
  - 前置/依赖流程 `lib/verify/spec.ts`、`runner.ts`、`lib/agent/acceptance.ts`：步骤支持 `phase:"setup"`（验收流程编译要求在流程最前面标出创建测试数据的前置步骤）；runner 记录前置失败的“能力签名”（忽略具体输入值/期望文案），共享同一前置的后续流程直接标 `skipped` + `blockedBy`，界面显示「未执行（前置阻塞）」，修复模型只收到根因，不再级联报错和重复等待。
  - 人工验证 `app/api/runs/[id]/manual-accept`、`app/api/projects/[id]/versions/[versionId]/manual-confirm`、`Workspace.tsx`、`VerificationPanel.tsx`、`PreviewPane.tsx`、`runner.ts`：仅在候选可用（打开检查通过、通用硬检查无失败/未完成、已有功能回归已通过、无新增破坏）时，在验收小窗/验收面板/预览横幅展示「人工验证」；点击后立即停止自检并保存为「人工验证中」版本；预览横幅提示手动走查，点「确认正常」把全部未通过/未执行流程按人工关闭处理（`waived` + 「人工验证确认正常」，结论 passed）；不可用场景隐藏按钮且服务端拒绝保存。
  - 停止报告与流程修正：验收中停止会把已跑出的部分检查结果保存到失败候选（`stopped:true`），同时仍识别为下一轮工作草稿；`reviewAcceptance` 改为比较归一化后的流程结构，避免属性顺序差异把“未改动流程”误判成“已修正流程”而重复验收。
- 验证：
  - `pnpm test:unit`：73 单测 + 5 probe fixture 全过；`tsc --noEmit`、`pnpm lint`、`pnpm run build` 通过。
  - `phase2`：新增 4 个场景（`placeholder-script`、`stuck-loading`、`setup-blocked`、`manual-verification`），与原 6 个共 10 个场景全过；最终代码重跑受影响 5 个（placeholder-script/stuck-loading/setup-blocked/manual-verification/working-draft）全过。
  - 按影响选跑 `verify` 13 个场景全过：blank-page、dead-button、animation-async-ready、partial-pass、verifier-misjudge、regression-waive-save、multi-assertion-repair、failure-snapshot-visual、human-readable-waived-readonly、clipped-wheel-layout-repair、targeted-verification、manual-stop、wrong-locator-rebind（共约 3 分钟）；未跑全量 e2e，也未重跑真实模型复评。
  - 项目 65f0b166 这类占位脚本/永久 loading 候选今后会被静态校验或加载检查直接拦截，不再进入 6 条流程逐个超时的级联路径。

## 验收 label 定位误判修复与快速回归（feat/repair-convergence，2026-12-24）
- 根因：表单页 `<label for="activity">报名项目</label>` + `<select id="activity">` 被流程编译成 `select {label:"报名项目"}`；探针在 `ALL_POOL` 上按 `accessibleName` 包含匹配并按文档顺序取第一个可见元素，命中 `.wrap` 整页容器，4 条流程停在「报名项目不是下拉框」且归因 `assertion`；`expectVisible {label}` 也被 `.wrap` 掩盖成假通过
- 修复：
  - P0 `lib/verify/probe.ts`：`label` 只从可标注控件（input/select/textarea/button/contenteditable/交互 role）解析，按 `el.labels`/`<label for>`/`aria-label`/`aria-labelledby` 匹配并按精确优先/控件优先/短名/深度排序，不再匹配容器和 `<label>` 本身；`findVisibleFor` 让 `select` 优先取 `SELECT`、`fill` 优先取可输入元素，类型不匹配返回 `code: "verifier"` 并附匹配统计与页面控件；`select` 选项同时按 `value` 与可见文字匹配
  - P1 `lib/agent/acceptance.ts`：编译/修正/反馈条件提示词明确 `label` 只为表单控件关联标签文字，下拉框优先 `role:"combobox"` + label 或真实 id；流程修正遇到“不是下拉框/不能输入文字/选中容器”优先改定位器而不是改应用
  - P2 测试：新增 `scripts/e2e/probe_fixture.py`（直接 Playwright 加载 fixture HTML，不构建、不启服务；5 例覆盖 label 填 input/select、aria-label/labelledby、按可见文字选 option、隐藏下拉框不被容器掩盖、select/fill 类型不匹配归 verifier），并接入 `pnpm test:unit`（node --test 改用 dot reporter 精简输出）；mock LLM 新增“表单标签应用”场景，`verify.py` 新增 `form-label-select`（46 场景，smoke 仍 9 个）
- 验证：
  - `pnpm test:unit` 69 单测 + 5 probe fixture 全过（12s）；`pnpm lint`、`pnpm run build` 通过；新场景 `verify.form-label-select` 单跑通过（5.9s）；用修复后探针重放该 case v1 HTML 的原始 6 条流程 6/6 通过
  - 定向回归（不改动 label/select/fill 之外的分支，现有 mock 流程无 label/select/fill 步骤）：12 个 e2e 场景全过（158s：flows.journey、features.seed-copy-data/runtime-error-repair、verify.dead-button/broken-modification/wrong-locator-rebind/partial-pass/hidden-duplicate-button/verifier-misjudge/manual-stop/form-label-select、publish.publish-lifecycle）
  - 提效（同机对比，均不含相同构建输出；构建缓存约 2s）：全量 45 场景 686s → 本次 170s（unit 12s + 定向 e2e 158s），**-75%（4.0x）**；命令输出约 3,923 → 1,585 tokens（e2e 1,438 + 单测/fixture 147，cl100k 估算，**-60%**；计入相同构建输出则 4,597 → 2,259，-51%）；单次迭代仅 fixture 11.4s 或单场景 5.9s。e2e 使用 mock 模型，真实模型 API token 前后均为 0
  - 未跑全量 46 场景与 phase2：本轮改动集中在 label 解析与 select/fill 分支，上述 fixture + 定向 12 场景覆盖相关路径；全量留到合并/部署前

## e2e 测试分层与按改动选测（feat/repair-convergence，2026-12-24）
- 背景：e2e 场景增长到 45 个，每次改动都全量构建 + 串行跑 8 个脚本反馈慢；且一个失败会中断后续所有测试，看不到全局结果
- 完成：
  - 8 个 e2e 脚本改为 `scenario(...)` 注册（共 45 个独立场景，其中 9 个核心链路标 `smoke`），公共工具抽到 `scripts/e2e/common.py`（环境、项目/数据助手、独立浏览器上下文、失败隔离、结果文件）；单个场景失败不中断其余场景/脚本，最后统一汇总
  - `scripts/e2e/run.mjs` 支持 `--only` / `--tag` / `--grep` / `--names` / `--changed` / `--base` / `--failed` / `--list` / `--fail-fast` / `--skip-build` / `--force`；构建前先用 `--list` 预检是否有匹配场景，空选择不启动服务
  - 按改动选测：`scripts/e2e/impact.mjs` 维护路径前缀→脚本映射，`--changed` 取 `git diff` 与未跟踪文件，运行受影响脚本全部场景 + 其他脚本的 smoke 场景；公共核心或未映射路径默认全量；只改文档/测试脚本时跳过 e2e，且改动全在 `scripts/`/文档时自动跳过 build
  - 失败记录写入 `.next/e2e-last-failed.json`，`--failed` 只重跑上次失败场景；`package.json` 新增 `test:unit` / `test:e2e` / `test:e2e:smoke` / `test:e2e:changed`；README 与 AGENTS 更新用法
  - smoke 场景：flows.journey、features.seed-copy-data、features.runtime-error-repair、verify.dead-button、verify.broken-modification、verify.partial-pass、verify.verifier-misjudge、verify.manual-stop、publish.publish-lifecycle
- 验证：`py_compile` / `node --check` 通过；`pnpm test:unit` 69 例通过；`--list` / `--only` / `--grep` / `--failed` 实测；smoke 9 场景通过；全量 45 场景通过（复用当前 `.next` 构建，本地 dev server 占用导致未重新 build；flows 2 / steps 7 / features 5 / verify 21 / publish 2 / versions 1 / a11y 1 / phase2 6 全过，总用时约 11.4 分钟，失败不中断与汇总机制已验证）

## 用户反馈多轮收敛：阶段一真实模型评测基线（feat/repair-convergence，2026-12-24）
- 背景：项目中用户看得见的问题（如 0385185c 大转盘奖项文字）多轮修改仍不收敛；先建立可重复的真实模型评测基线，再进入阶段二“反馈条件驱动 + 诊断/换方法 + 尝试账本 + 版本保存规则”的闭合修复回路
- 用例集（`scripts/eval/cases/`，6 个，覆盖五类）：布局遮挡 2（`layout-wheel-labels`、`layout-wheel-v4`，脱敏自历史转盘项目 v1/v4 HTML + 用户原话 + 原验收流程/结果）、交互无反应 1（`interaction-mobile-overlay` 手机端按钮被底部浮层遮挡）、运行报错 1（`runtime-legacy-data` 旧格式预算数据导致页面报错）、数据丢失 1（`data-loss-legacy` 升级后旧格式笔记显示空白）、计算/状态错误 1（`state-checkout-typing`，脱敏自历史电商项目 v1 的“结算页输入手机号自动跳回首页”）；所有用例通过条件客观可核对，起始状态经 `--validate-only` 验证均不满足
- 评测脚本：`scripts/eval/run.mjs` + `run_cases.py` + `oracles.py`，Playwright 驱动真实工作台、隔离临时 DB 与端口、每案例每轮发送一次用户反馈（最多 2 轮），独立浏览器 oracle 不使用产品验收报告自评（支持 Range 多点可见性、移动端视口、键盘输入、reload 持久化、旧数据预置、未捕获错误检查）；每轮分别判定“最新候选是否修好”和“用户当前已保存版本是否修好”，并单记是否保存版本
- **阶段一基线结果（dev 5c436fc，真实模型 deepseek-flash，6 案例 × 3 次 = 18 次运行）**：
  - 用户可见问题消失（两轮内，当前已保存版本通过条件）：**13/18（72.2%）**；第 1 轮修好 11 次，第 2 轮修好 2 次
  - 候选内容已修好：13/18（72.2%）；候选修好但未交付：0 次；保存新版本：18/18（至少保存过一次；**保存成功不等于修好**）
  - 分案例：data-loss-legacy 3/3（平均 9.4s / 3,561 tok）、interaction-mobile-overlay 3/3（10.6s / 4,792）、runtime-legacy-data 3/3（13.0s / 6,464）、state-checkout-typing 3/3（第 1 轮 2/第 2 轮 1；76.7s / 104,393）、layout-wheel-labels 1/3（139.4s / 67,734）、layout-wheel-v4 0/3（270.5s / 114,255）
  - 总消耗：903,596 tokens（输入 765,789 / 输出 137,807），108 次模型调用，总墙钟 1,613.7s（平均 86.6s/次、50,200 tok/次）；增强模型调用 0 次（基线未配置）
- 观察：简单交互/旧数据迁移/状态错误类当前 flash 可在一轮内修好（作为防退化对照）；真正未修好的集中在需要“整体几何/布局重构”的转盘案例（8 个标签仍被相邻扇区或 hub 遮盖）。另 state-checkout-typing #1 第 1 轮候选实际已修好，但自动验收流程把输入框值当成页面文字断言导致被拒、未保存，第 2 轮才交付，说明“验收条件/保存回路”本身也会制造不收敛
- 阶段门：按计划阶段一完成后先停下汇报，未开始阶段二代码修改；下一步待确认后进入条件预检、基线感知保存、诊断/换方法阶梯与增强模型
- 产物：`scripts/eval/README.md`、`docs/eval/baseline.md`、`docs/eval/baseline.json`；仓库不包含密钥、`.env`、模型地址或个人信息

## 转盘遮挡裁切识别、定向二轮验证与人工终止（dev，2026-12-24，转盘奖项展示反馈）
- 现象：项目 58c3b24e 4 个版本的用户反馈“奖项内容为空/截断/只有一两个正常”，但自动验收全部通过，多轮修改没有解决
- 根因：
  1. 8 个 `.sector` 用 90° 顶角的 `clip-path` 三角形按 45° 步进旋转，相邻扇区互相覆盖；后续扇区盖住前面扇区的文字，圆形 `overflow:hidden` 又裁掉标签边缘。后续版本一直在调字号/宽度/位置，没有改扇区几何
  2. 探针 `isVisible` 只看尺寸/display/visibility/opacity，不检查 `clip-path`/溢出/兄弟遮挡；`expectText` 用 innerText 也会命中被裁掉的 DOM 文字；流程只检查一个奖品文字，因此自动验收全过、没有失败快照和修复
- 布局可见性：探针新增 `paintCheck`（文本 Range 行中心点/元素采样点 + `elementFromPoint` 命中自身/后代/祖先），`expectVisible`/`expectHidden`/`expectText` 使用；DOM 存在但实际不可见返回 `layout` 失败和自然语言“「手机」已经渲染，但被其他内容遮挡或裁切，页面上看不到”及遮挡元素红框；`layout` 不走流程修正，直接修应用并在修复提示词中要求优先检查 clip-path/overflow/z-index/定位/旋转几何；编译提示词要求轮播/奖池/列表等多项展示至少检查 2–3 个代表性条目
- 定向验证：`VerificationReport` 增加 `incomplete`（一律 blocked，`accept` 拒绝保存/人工关闭）；`verifyCandidate` 支持 `focusFlowIds`：修复候选只先跑 open + 上轮失败流程，失败立即返回不完整报告，通过后再补跑剩余通用检查和流程；`Workspace` 只在失败项全部是 flow 时传 focus ids，修复链最终失败时再补跑一次完整验收并把完整报告写回失败候选（新增 `POST /api/runs/:id/report`）
- 人工终止验收：验收小窗、验收面板、预览验收横幅新增「终止验收」，Composer 按钮在验收阶段显示「终止验收」；AbortSignal 触发时立即销毁所有验收 iframe/让探针命令结束并调用 cancel 接口，当前版本不变、不保存坏候选
- 修复终止后卡片一直 loading：iframe 加载 Promise 在销毁时 reject、验收 Promise 与 abort 竞速保证立即返回、取消接口无论是否撞上流收尾都立即把 run/候选落为 failed、取消请求去重并在刷新项目详情前等待落库，避免刷新读到旧 running 状态
- 验证：真实项目 v4 HTML 重放，原版返回 `layout`（“「手机」已经渲染，但被其他内容遮挡或裁切…上方被「现金红包 5元」覆盖”），把 clip-path 改成 45° 楔形后同一流程通过；单测 59 例全过（新增不完整报告保持 blocked/人工关闭不能放行）；verify e2e 新增场景 19（裁切转盘 layout 检测并修复）、场景 20（定向验证跳过非重点流程后再跑全量保存 v2）、场景 21（人工终止自动验收 0.81s 生效且当前版本不变），21 个场景全过；lint/tsc/build 与全量 7 套 e2e 通过

## 自动验收误判治理与失败文案人类化（dev，2026-12-24，转盘抽奖项目反馈）
- 现象：项目 2219efdf 转盘抽奖应用手动验证正常，但 4 条流程全被自动验收判失败；失败文案显示“期望：看到「#mask」/未找到「#mask」”；人工关闭 4 项后点「查看问题现场」仍出现手动验证/关闭操作
- 根因：
  1. 验收注入样式把 `animation-duration`/`transition-duration` 全量归零，破坏了转盘 `transitionend` 驱动流程，结果只能等 4.6s 兜底定时器，而探针 `expectVisible` 只轮询 2.5s
  2. 流程编译器编造了 `#rec .rec`（真实结构是 `#recList` + JS 动态 `className='rec'`），原校验只看流程结构不看 HTML
  3. 失败文案直接回退到 CSS 选择器；旧流程没有人类可读描述
  4. 已关闭检查打开问题现场时，弹层没有读取 `waived` 状态
- 修复：
  - 移除验收注入的动画/过渡归零（验收 iframe 本就在视口内可见，静态快照展示层仍单独禁用动画）；流程开始前/动作后/断言前调用探针 `waitForReady`：等待有限 CSS 动画/过渡（`document.getAnimations()`，忽略无限装饰动画）、可见加载态（`aria-busy`/progressbar/loading/spinner/skeleton/“加载中/转动中/请稍候”等）、`appStorage` 在途请求与包裹后的 fetch/XHR；动作轮询 3.5s、断言轮询 6s、单流程超时放宽；超时在失败详情写明“等待页面加载或动画结束超时（原因）”
  - 数据加载就绪：探针复用 appStorage `pending` 请求表，并统计 fetch/XHR；生成提示词要求异步加载显示可观察加载态并在完成/失败后清除；流程等待数据 ready 后再断言最终内容，不断言加载占位
  - 人类可读：`VerifyStep` 增加 `desc`（中文步骤说明，校验丢弃含 `#id`/`.class`/选择器/代码的描述，不参与断言签名，旧流程可补全）；编译/流程修正提示词要求每步写 desc；探针在旧流程缺 desc 时从 DOM 推导自然名称（`#mask`→“「恭喜中奖」弹窗”、`#mClose`→“「开心收下」按钮”、按钮/输入框/画布等），失败 detail/快照红框 label/期望与实际全部不再出现 CSS 选择器；UI 对旧报告用快照 DOM 把历史选择器文案也转成自然名称
  - 编译期选择器校验：从 HTML 的 id/class 属性和 JS/CSS 提取真实标识，纯 CSS 定位器引用不存在的 id/class 时反馈给模型重试（`#rec .rec` → `#recList .rec`）；重试仍不存在（如白屏页面）则保留流程交给通用检查拦截
  - 已关闭只读弹层：打开问题现场传入 `waived`，显示「人工关闭」徽标与确认时间，底部只保留「关闭」，不渲染手动验证/关闭此项
- 验证：`scripts/test-verify.mjs` 新增 3 例（desc 清洗/保留与签名、人类 describeStep、CSS 定位器校验），单测合计 58 例全过；verify e2e 新增场景 17（2.8s CSS transition + transitionend 才显示结果、1.8s 加载中 + aria-busy 数据加载，流程全线通过）与场景 18（旧流程无 desc 时失败文案不含 `#prizeDialog`、含“恭喜中奖/弹窗”；人工关闭后问题现场只读仅关闭按钮），18 个场景全过；WebKit 实测转盘动画/加载场景验收通过；lint/tsc/build 与全量 7 套 e2e 通过

## 验收失败现场快照与红框定位（dev，2026-12-24，交互优化）
- 问题：未通过节点只有大段文字 detail，用户要在长文本和页面里自己找差异，无法快速判断自动验收说得对不对
- 方案：探针在验收失败瞬间采集**静态 DOM 现场快照**（保留已渲染 DOM/CSS/表单值，剔除脚本、事件属性、`javascript:` 链接和验收探针节点）及问题区域文档坐标，随验收报告保存（`VerificationCheck.visual`，快照上限 80KB、最多 8 个红框）；不引入截图库/服务端浏览器，仍是单文件应用的轻量方案
- 红框规则：文字/控件断言失败优先框出页面上的相近可见文案/控件（如期望「全天续航」时框住实际显示的「全天候续航」），框到文字节点本身而不只是整行容器；遮挡同时框目标和遮挡元素（虚线）；数量不符/应隐藏仍显示框实际元素；找不到目标/页面报错/白屏/通用硬检查失败框整页并标注原因
- 交互：失败节点显示 16:10 缩略图 + 红框/编号 + “期望 / 页面实际”短句，原始长诊断折叠为「诊断详情」；点击缩略图或「查看问题现场」打开大图弹层，含编号图例、完整诊断与「手动验证 / 确认没问题，关闭此项 / 关闭」，支持 ESC/遮罩关闭与焦点归还；人工关闭后收成单行并保留「查看问题现场」；无快照的旧报告回退原文字展示
- 安全与边界：展示用 `sandbox=""` iframe（无脚本、无 `allow-same-origin`）+ 严格 CSP（禁止网络，仅允许 inline style/data 图片），服务端与展示前双重清理；DOM 快照不还原 canvas/视频/动画，也不生成 PNG
- 验证：单测 55 例（新增快照清洗/超限丢弃/展示文档红框 3 例）、lint、tsc、build 全过；verify e2e 新增场景 16（近似文案红框覆盖校验、多失败编号标注、问题现场弹层、移动端不溢出）并在场景 4 校验白屏整页红框，16 个场景全过；全量 7 套 e2e 通过；WebKit 实测快照弹层红框准确框住「全天候续航」（113×26 CSS px）且 ESC 可关闭

## 同一流程断言一次报全与进度感知修复（dev，2026-12-24，AI 眼镜项目连续重试反馈）
- 现象：项目 64da824f 的「首页展示眼镜品类与核心卖点」流程连续修复多次仍失败，最后一次停在「全天续航」；每次重试都从版本 1 重新开始，重复修前面的文案
- 根因：
  1. 版本 1 只在未渲染的 JS 常量（`CATEGORIES`/`SELLING_POINTS`）里写了「镜片方案」「配件」「2K识物镜头」「全天续航」，页面实际渲染的是近义文案（「2K 长焦识物镜头」「全天候续航」），且首页没有展示品类列表；验收流程从源码常量取了断言文案，页面有 4 条断言实际未满足
  2. 探针遇到第一条断言失败就停止，报告一次只暴露第一个缺失文案；修复模型每轮只能看到这一条，而自动修复上限是 1 个修复候选。每次用户再点「修复未通过项」都从不可变的版本 1 重新修改，于是重复「补品类 → 改 2K → 停在全天续航」，永远修不到最后一条
  3. 失败诊断里的实际可见文字只截取 180 字，在核心卖点之前就截断了，模型看不到页面已有的「全天候续航」等近义文案
- 修复：
  - 探针把断言视为无副作用步骤：同一批次内继续执行后续断言（最多收集 8 条失败），一次返回全部 `failures`；动作/报错/超时仍立即停止
  - runner 把多条失败格式化为「第 N 步「…」未通过：…；第 M 步…」，修复模型一次看到全部未通过项；实际可见文字截取 180→360 字、检查 detail 上限 800→1200 字，`fixIssues` 预填保留 700 字
  - `MAX_REPAIR_ATTEMPTS` 1→2，但相同失败签名（保留到 500 字以覆盖多条失败）仍立即停止：只有失败项确实变化/减少时才允许再修一轮，既有原地打转保护不放松
  - 新增 mock/e2e 场景 15：同一流程 `alpha`/`beta` 两条断言同时失败 → 第一次修复请求同时包含两条未通过项 → 只修掉 `alpha` 后失败项减少，允许第二轮修复 `beta` 并保存版本
- 验证：`scripts/test-*.mjs` 52 单测、`pnpm lint`、`tsc --noEmit`、`pnpm run build` 全过；verify e2e 15 个场景全过，全量 7 套 e2e 通过

## 验收误判的人工复核与失败归因（dev，2026-12-23，验收器 bug 复盘）
- 现象：AI 眼镜电商站应用本身正常，验收流程 `nth:0` 选中了隐藏视图按钮，系统把已有流程判成“修改破坏旧功能”并反复修应用；工作台里没有“验收器可能错了”的出路
- 为什么工作台外能找到根因：外部能同时看到失败候选 HTML、流程 JSON、报告 detail、探针源码并用 Playwright 重放；工作台里的修复模型只拿到摘要后的失败信息和整份 HTML，既看不到探针实现，也没有权限修改验收流程/验收器，还被要求去改应用——自然反复修应用也修不到验收器 bug
- 人工复核：`VerificationCheck.waived` 记录人工关闭（时间由服务端写入）；失败节点提示“自动验收可能误判…”，提供「手动验证」（已保存版本定位预览；未保存候选打开独立沙箱可交互预览）和「确认没问题，关闭此项」。关闭后保留原始失败原因并标「人工关闭」，重新计算 verdict/ok；硬检查关闭需二次确认；人工关闭只作用于当前候选/版本，不继承到新版本
- 接口：新增 `POST /api/projects/:id/versions/:versionId/waive`，只更新 `version_checks.report` 不改版本 HTML；`POST /api/runs/:id/accept` 支持 `waiveCheckIds` 及失败任务/候选——仍有阻断项时返回 `saved:false` 并记录关闭进度，全部解除后保存版本并清理 run 错误；新增 `GET /api/runs/:id/candidate` 供候选手动验证
- 失败归因与止损：新增 `verifier` 失败码；探针在目标找不到但页面存在同名可见控件/文字时标 `verifier` 并附“疑似验收器定位误判”；`repair` 遇 `verifier` 不再调用应用修复，直接标记需要人工复核；修复后与上次失败签名相同（忽略易变页面诊断）也停止自动修复转人工，避免反复修应用
- 界面：`VerificationPanel` 展示人工复核提示、人工关闭徽标与计数；`PreviewPane` 部分通过横幅支持逐项人工确认；新增 `CandidatePreviewDialog`（无 `allow-same-origin`、独立内存测试存储）
- 验证：`scripts/test-verify.mjs` 新增 waived 重算/回归放行/verifier 清洗/失败签名去噪 4 例（单测合计 52 例）全过；verify e2e 新增 4 个场景（疑似验收器误判不调用应用修复 + 候选手动预览 + 关闭后保存版本；已保存 partial 版本原地关闭且 HTML 不变；回归失败修改关闭旧流程后保存；硬检查关闭二次确认且仍有阻断项时不保存），14 个场景全过；`pnpm lint`、`tsc --noEmit`、`pnpm run build` 与全量 7 套 e2e 通过

## Safari 生成中无法上滚 + 验收节点状态反馈（dev，2026-12-23，验证反馈）
- Safari 滚动：Safari 的 scroll 事件晚于流式增量回流，仅靠 onScroll 解除底部吸附时，下一帧自动滚动会把用户拽回底部。现在在 wheel 向上、手指向下滑、拖动滚动条时立即解除跟随并取消待执行的 rAF；自动滚动执行前再确认一次仍应跟随。WebKit 实测生成中向上滚后 1.2 秒内保持位置，不再被拽回
- 验收状态：每个检查节点新增显式状态标签（检查中/通过/未通过/跳过）、运行中高亮、失败节点红色高亮与失败详情；失败节点在后续检查与修复期间持续保留，正在修复时标题显示“自动验收未通过 N 项，正在修复…”。WebKit 打开失败项目确认失败节点显示「未通过」及原因

## 隐藏视图同名按钮导致验收误判（dev，2026-12-23，AI 眼镜项目反馈）
- 现象：AI 眼镜电商站修改后“可切换商品配置并加入购物车/下单支付闭环跑通”回归失败，提示找不到「查看详情」「加入购物车」，但页面控件列表里明明有这些按钮；连续修改 3 次都被判定“修改破坏已有功能”，无法修复
- 根因：单页多视图里首页和分类页都渲染同名按钮。探针 `findAll` 先在全部匹配（含隐藏视图）上取 `nth:0`，再判断可见性，结果选中了隐藏首页卡片里的按钮；实际可见分类页按钮从未被选中。流程和修改都没有问题
- 修复：`nth` 改为只在可见匹配中取；`expectCount` 同步按可见列表取 nth；修改产生回归失败时先走流程修正/补丁修复再决定是否拒绝，不直接丢弃候选
- 验证：用该候选 HTML 在真实浏览器重跑两个失败流程，分别 8/12 步全部通过；新增 mock 回归场景「隐藏视图应用」（隐藏视图和可见视图都有同名「查看详情」按钮，切换后用 nth:0 点击），verify e2e 11 个场景全过

## 可用优先：三级结论、部分版本与补丁修复（dev，2026-12-23，AI 眼镜站重试反馈）
- 问题：多数检查已通过但 1–2 条流程失败时，系统仍整份重写 HTML 重试（三次候选 4a400545/122d356b/505db1e1，越改越偏），既丢弃接近可用的产物，又把流程漏关浮层（`<b>landing_view</b>` 遮挡「去结算」）当成应用坏掉
- 完成：
  - `computeVerdict` 三级结论（passed/partial/blocked）：通用硬检查失败或零流程通过=blocked；硬检查全过且至少一条流程通过=partial；服务端按检查项重算，版本保存报告
  - `accept` 允许 partial 保存为可用版本；修改/修复区分已有回归流程（失败不替换当前版本）与新增流程（失败可先交付为待处理）
  - 验收失败增加 `overlay` 归因（记录遮挡元素文字）；`target/overlay/assertion` 先走受保护流程修正（可插入关闭浮层步骤），修正仍失败才修应用；瞬时 flow 失败在同一候选全新 iframe 重跑一次
  - 修复改为补丁优先 `repair`（复用 PATCH_SYSTEM/applyPatch），补丁不可用或校验不过才回退一次全量修复；自动重试从最多 2 轮收敛为 1 轮修复候选
  - 版本/验收面板新增 partial 状态：琥珀色“可用，已通过 N 项，K 项待处理”，失败节点保留；提供「修复未通过项」按钮自动把失败项填入 Composer，预览横幅也提示
  - 首次访问由 `proxy.ts` 在工作台路由上先签发 owner_id，修复首页并发 API 首次签发不同 Cookie 导致的数据接口 404/偶发丢失
- 验证：48 单测（新增三级结论/回归/overlay 4 例）全过；e2e 新增场景 9（partial 先存版本 + 修复预填）、场景 10（补丁修复保留原 v1 HTML）及原有场景更新，flows/steps/features/verify/publish/versions/a11y 单独全过；WebKit 验证 overlay 归因（真实候选点击被 `b「landing_view」` 遮挡返回 code=overlay）
- 剩余：需部署后重跑 AI 眼镜真实模型确认多数通过的候选能直接落为可用版本

## 验收流程修正：先分清“测试漏步骤”还是“应用有问题”（dev，2026-12-23，AI 眼镜电商站反馈）
- 复现：项目 7a52427c 下单/埋点两条流程 3 次验收失败，应用本身核心功能正常
- 3 次尝试：① 首版修复了存储失败；② 再次改动布局/文案但两条流程仍失败；③ 给埋点视图补了「埋点」导航入口并改文案（解决看板原先不可达），但流程仍只按 Tab 没点导航，两条断言依旧失败
- 根因：流程编译漏了单页多视图的进入步骤（reload 后回首页要先点「订单」；看板要先点「埋点」），失败被当成应用 bug 修了 3 次；用 WebKit 手工按正确步骤验证候选 2，订单页与埋点看板（add_to_cart/order_success）全部可用
- 机制：
  - 编译规则新增单页多视图要求：断言订单页/看板/弹层前先点进入按钮；reload 后默认回首页要重新进视图；不要断言隐藏区块
  - 断言/定位失败先走 `reviewAcceptance` 受保护流程修正：只允许插入操作步骤、更新定位器；原有操作/输入/断言必须按顺序完整保留，禁止增删/改写断言或流程，确认应用缺失才进入应用修复
  - 修正结果记录在候选流程/验收报告里，界面显示「验收流程已补充操作步骤/更新定位器，未改动应用；再次验收」
- 验证：`scripts/test-verify.mjs` 新增 5 例流程修正校验（共 44 例）全过；已用 WebKit 对失败候选按正确导航步骤验通订单与埋点流程

## 可见验收小窗（dev，2026-12-23，产品优化）
- 动机：验收过程只显示文字检查项，用户看不到系统实际怎么操作应用；把验收 iframe 本身展示出来
- 完成：`VerifyStage` 右下角固定小窗（460px 宽，1280×800 等比缩放），实时显示当前检查项和“通过后才保存版本”，自动验收的点击/输入/刷新都在小窗里可见；`pointer-events:none` 不拦截用户操作，`aria-hidden` 避免与验收面板重复播报；小窗在视口内也顺带避免 WebKit 定时器节流
- 验证：WebKit 真实生成番茄钟，小窗显示当前检查项与候选页面，验收通过后正常出预览，无 pageerror；lint/tsc 通过

## Safari 自动验收超时与空列表断言（dev，2026-12-23，本地 Safari 验证反馈）
- 现象：待办清单在 Safari 下自动验收连续 3 次失败，报“页面 12 秒内没有响应”“验收步骤执行超时”；更早一次失败是“实际看到已办事项，却断言待办事项”
- 根因 1：验收 iframe 原先放在视口外（left:-12000px），WebKit 会节流离屏 iframe 的定时器（实测 10ms 定时器 1 秒只跑 7 次，视口内为 37 次），探针轮询变慢导致命令超时
- 根因 2：验收流程把空数据时隐藏的列表容器（`#todoList`/`.list`）当可见元素断言，并凭常见命名猜测按钮文案；应用本身正常，属于验收流程误报
- 修复：验收 iframe 移到视口内、`opacity:0` + `pointer-events:none` + 底层（不遮挡不拦截点击）；页面不可见时等待回到前台再开始下一项检查；验收编译规则新增“空状态下不要断言列表容器，先创建一条数据再断言文字”“断言文字必须来自页面已有文案或流程输入值”“不要猜不存在的选择器”
- 验证：用 WebKit 直接跑失败候选的验收流程，原先 12 秒超时变为立即返回具体缺失目标；用 WebKit 在本地服务跑通待办生成到验收通过；刷新失败项目会恢复可编辑计划，确认后按新规则重新编译验收

## 生成被停止后无法继续输入（dev，2026-12-23，本地验证反馈）
- 现象：计划已生成、生成中途停止/失败且还没有版本时，计划卡不是可编辑状态，Composer 处于“等待确认”不可输入，且失败的停止任务没有重试按钮——界面卡死
- 原因：`open()` 只在最后一条 run 是成功计划时恢复 `planDraft`；生成失败/停止后最后一条是 generate，`planDraft` 为空，Composer 进入 waiting；同时 Thread 的兜底操作只判断是否存在任何 plan/generate，失败过的也会被算作有内容
- 修复：没有版本且没有成功生成时，总是恢复最近一次成功规划作为可编辑计划；兜底操作改为只在没有成功 plan/generate 时隐藏
- 验证：用受影响项目在 WebKit 重新打开，计划恢复可编辑并出现「确认并生成」；新增 `scripts/e2e/verify.py` 场景 8（需下次完整 e2e 跑）

## Safari 流式读取兼容（dev，2026-12-23，本地 Safari 验证反馈）
- 现象：Safari 生成时前端报 `res.body.pipeThrough is not a function`
- 修复：客户端 SSE 读取从 `pipeThrough(new TextDecoderStream())` 改为 `getReader()` + `TextDecoder` 手动解码，保留流式增量；`getReader` 不可用时回退 `res.text()`
- 验证：WebKit 浏览器完整跑通“待办清单”计划 → 生成 → 自动验收通过，无 pageerror；服务端 Node 侧流式读取保持原实现

## 生成结果可用性：候选验收与版本门禁（dev，2026-12-23，面试官复测反馈）
- 反馈：2048 首次生成代码报错后靠一键修复；待办清单预览空白、修改后仍不可用；要求生成结果稳定可交互、可继续修改。
- 根因：版本在静态校验通过时就入库并成为当前版本，真正的运行错误只能等用户看到后补救；静态规则看不到白屏、点不动、刷新丢数据；空白探测和 8 秒自动修复只能覆盖个别现象，修复结果也不验证。
- 完成：
  - 候选与版本分离：生成/修改/修复产出候选（`candidates` 表），不改 `current_version_id`；客户端验收通过调用 `/api/runs/:id/accept` 才 `saveVersion` 并写 `version_checks`；失败候选不进入版本历史。页面刷新后由 `pendingCandidate` 继续验收。
  - 验收流程：由计划验收标准/修改要求编译为 JSON 操作流程（fill/click/press/select/expect/ reload）；旧流程默认保留，只能改定位器，改断言或删流程必须引用用户原话；修复不允许删改流程。首次生成编译失败直接报错，修改/修复退回旧流程（不拿无流程候选冒充通过）。
  - 浏览器验收：`lib/verify/{spec,probe,runner}.ts`；离屏但布局的沙箱 iframe（无 `allow-same-origin` + CSP）+ 独立内存存储；通用检查（打开/可见/存储慢/存储失败/已有数据）+ 流程（含 reload 持久化）。离屏 iframe 会暂停 CSS 动画，验收样式将动画/过渡归零，避免停在 opacity:0 误判。
  - 失败处理：失败带 `code`（target/assertion/app-error/timeout）。全部 target 且未重绑时，先按当前 HTML 重绑一次流程（不改应用）；否则带结构化失败修复候选，最多 2 次；仍失败保留当前版本并给出具体失败项。验收器自身故障走 `reject`，不让模型盲修。
  - 界面：执行区/版本卡片显示验收通过项数与可展开检查项，验收中预览仍显示上一个可用版本；移除生成后 8 秒定时自动修复（运行中报错的手动一键修复仍保留，且同样走验收）。
  - 验收流程生成也计入限流/用量；`BENCH_OUTPUT_DIR` 会留存验收流程原始输出便于复盘。
- 验证：`scripts/test-verify.mjs` 11 例（累计 39 例）全过；新增 `scripts/e2e/verify.py` 7 个场景（死按钮/白屏/刷新丢数据/带数据崩溃/改坏交互保留旧版本/刷新续验/错误定位器重绑）全过；原有 6 套 e2e、lint、tsc、build 全过。
- 真实模型（deepseek-flash）：2048 首版因“存储写入失败时未处理拒绝”被拦，修复 1 次后通过（4 calls / 36,902 tokens / 66s）；待办清单首版直接通过（2 calls / 8,659 tokens / 18s）；待办修改标题生成版本 2，旧 4 条流程回归 + 新增标题流程全部通过（2 calls / 9,489 tokens / 4s）；随后用独立 Playwright 在真实预览添加任务并刷新，数据仍在。真实过程暴露并修复了“离屏 iframe 暂停 CSS 动画导致验收误报”和“错误定位器让模型改应用”两个问题。
- 状态：代码与文档已完成，尚未部署到线上、未跑固定题集多次评测；下一步按计划补全题集统计（首次通过率/修复后通过率/修改回归存活率/误报率）。

## 步骤级进度与补丁重试（dev-v2，2026-12-23）
- 完成：计划步骤升级为「标题+验收标准」；生成时按计划步骤逐条展示进度（`<!--STEP:n-->` 流式标记解析，漏标优雅降级）；校验失败先归属到具体步骤，最小补丁重试（SEARCH/REPLACE 模糊应用），失败回退定向全量重试，仍失败报错含步骤名并保留当前版本；每步状态持久化到 `runs.steps`，刷新可还原
- 新增：`lib/agent/attribution.ts`（问题→步骤归属规则）、`lib/agent/patch.ts`（补丁应用器）、`scripts/bench-gen.mjs`（生成质量基准，mock 确定性场景 + `--real` 真实模型）、`scripts/e2e/steps.py`、`scripts/test-*.mjs`（单测 19 例）
- 验证：`pnpm lint`、`pnpm run build`、`pnpm test:e2e`（6 套）全过；真实模型 bench 5/5 成功、22,675 tokens / 48.0s（基线 31,005 / 86.5s，省 27% token、45% 时间）；补丁应用率实测 4/5（80%）高于盈亏平衡门槛 74%，补丁路径成立
- 状态：已合并回 dev 并快进到 main、已部署到生产（线上与 main 一致）；仅剩录屏

## 单文件应用内链死链防护（dev-v2，2026-12-23，源自线上项目 v3 手动验证）
- 教训：单文件应用没有多页面，a 标签 href 指向站内路径必然 404；v3 用户只能靠「全局拦截弹窗」兜底，正确做法是生成时就不产生死链
- 完成：生成/修改/修复共用硬约束新增第 5 条（href 禁止站内路径，页面切换用视图切换/页内锚点，外链才用 target="_blank"）；静态校验新增 `dead-link` 问题（`#` 锚点、外链、mailto/tel/javascript: 放行，空 href 与相对路径拦截）；归属规则新增 dead-link 关键词（导航/链接/页面/入口/菜单/栏目）与 external-resource 关键词补充（商品/内容，修复电商站类计划归属不到的盲区）
- `findProblems` 抽取为纯模块 `lib/agent/validate.ts`（可单测）；新增 `scripts/test-validate.mjs`（单测 9 例，累计 28 例）；e2e steps.py 新增死链场景（校验拦截 → 补丁定向步骤 2 → 干净版本）；验证全绿

## 进度标记协议强化与滚动吸附修复（2026-12-23，线上手动验证发现）
- 问题 1：真实模型常不输出「完成一步后打标」的标记（bench 原始输出显示全有或全无），无标记时执行链所有步骤只能最后一次性变 success
- 修复：协议改为「每开始实现一步先输出 <!--STEP:n-->，全部完成后输出 <!--STEP:DONE-->」（开始前输出更易遵守），系统提示词与计划文本双重提醒；解析器支持 DONE（=全部成功）；stripStepMarkers 同步支持 DONE
- 实测（真实模型 bench）：满分标记合规 4/5（此前 ~50-60%），5/5 成功不劣化；无标记时仍优雅降级为一次性完成
- 问题 2：生成中对话区轻微向上滚动（<140px）会被判定为「仍在底部」而保持吸附，下一个增量把用户拽回底部
- 修复：吸附改为意图优先——任何向上滚动立即解除跟随，向下滚回底部才恢复；e2e steps.py 场景 1 改为矮视口（500px）并新增回归（生成中上滚 80px 不被拽回）
- 验证：28 单测、6 套 e2e、lint/tsc/build 全绿

## 笔试文档与 README 同步（2026-12-23）
- 笔试文档移入仓库目录后加入 .gitignore（`ROOT-笔试-*.md`）：含机密原文、服务器地址与个人信息，公开仓库不可提交
- 文档附节按最新方案重写：完成程度（新功能 + 28 单测/6 套 e2e + bench 实测区间）、扩展优先级移除已完成项并重排（版本 diff → 用量面板 → 数据导出 → 服务端运行级校验 → 可选账号）；README 完成程度/扩展优先级同步更新
- 数字均与 scripts/bench/outputs 原始 result.json 核对（tokens 22.7k–27.5k、补丁应用率 80–100%、修改平均 5.2k tokens/次省 ~77%）

## 计划卡实时步骤状态（2026-12-23，手动验证发现）
- 现象：确认后计划卡所有步骤一次性打勾，「正在按计划生成」只是角标——逐步推进只在执行链里，用户盯着清单看会觉得不对劲
- 完成：计划卡非编辑态按每步状态渲染——待执行（空心圈）、进行中/重试中（转圈）、成功（勾）、失败（红色警告 + `步骤 N 失败` 可访问标签）；状态来源三级：live 流式状态 → 本次生成的持久化状态（生成 run 的 steps）→ 计划文本兜底（旧数据全部显示勾）
- e2e：steps.py 慢速场景断言生成中计划卡有实时转圈；双失败场景断言刷新后计划卡「步骤 2 失败」标记还原；lint/tsc/build/6 套 e2e 全绿

## 限流可配置（2026-12-23）
- 每访客/每 IP/全站限额改为可用 `LIMIT_PER_OWNER` / `LIMIT_PER_IP` / `LIMIT_TOTAL` 环境变量覆盖（默认 20/40/200 不变）；本地 .env.local 调高避免手动验证频繁触发；.env.example 与 README 已同步

## 示例需求调整（2026-12-23）
- 首页示例需求新增「做一个AI眼镜的电商独立站」并置于第一位（源自线上验证的真实场景）；bench 的 5 条基线示例保持不变，确保对比口径一致

## 修改流补丁化（dev-v2，2026-12-23）
- 动机：演示数据实测 modify 每次全文重写 ~23k tokens（输入输出都随 HTML 线性增长），是 token 的最大黑洞；补丁基建（patch.ts）已就位且实测可用
- 完成：modify 改为补丁优先阶梯——最小补丁（SEARCH/REPLACE）→ 应用后校验通过即存版本；补丁不可用或校验不过回退全量重写（与生成流程兜底一致，成功率底线不变）；PATCH_SYSTEM 措辞通用化（修改补丁与修复补丁共用块格式，上下文由用户消息区分）
- 验证：e2e 新增修改补丁路径与回退路径两场景（steps.py 场景 6/7，因场景增多改为每场景独立浏览器身份，避免触发 20 次/日限流）；真实模型 bench 第三阶段：5 条修改指令补丁直接成功 5/5、语义生效 5/5、平均 5,204 tokens/次（省 ~77%）；lint/tsc/build/6 套 e2e 全绿

## 弹层不响应预览区点击（dev-v2，2026-12-23，手动验证发现）
- 现象：发布弹层、版本历史面板在点击预览 iframe 时不会关闭
- 根因：iframe 内的点击不会冒泡到父文档，antd Popover 的 document 级 outside-click 监听收不到；焦点移入 iframe 时父窗口会触发 blur
- 修复：新增共享 hook `useCloseOnWindowBlur`（open 时监听 window blur → 关闭并复位面板内状态），接入 PublishControl 与 VersionSwitcher；e2e 在 publish.py / versions.py 各加一条回归（点击 iframe 左下角避开弹层遮挡 → 断言弹层隐藏）；验证全绿

## 线上部署验证与笔试交付（2026-12-23）
- 生产服务器部署验证通过，在线环境可用
- README 按笔试要求补全：新增「完成程度」章节（哪些做了、哪些没做），重写「扩展优先级」（删除已完成的真实模型验证项，按投入产出排序 5 条），线上验证状态更新
- 笔试文档副本（标题标注姓名，回收处含部署链接与代码链接）创建于仓库外，不进公开仓库（原文档声明不可外传，且仓库约定不提交服务器地址）

## 部署脚本（2026-12-23）
- 新增 `scripts/deploy.sh` 与 `npm run deploy`：封装 `git pull --ff-only` → `pnpm install --frozen-lockfile` → `NODE_OPTIONS=--max-old-space-size=1536 pnpm run build` → `pm2 restart atoms`，支持 `PM2_APP` 覆盖应用名；README 与 AGENTS 已同步

## 版本展示多版本优化（2026-12-23）
- 已完成：预览工具栏横向版本条最多展示最近 3 个版本，正在查看的早期版本固定显示在最前（替换最早的一个最近版本）；「更多」按钮紧跟最近版本之后；版本数 > 3 显示「更多」历史面板（搜索版本号/摘要、倒序可滚动列表、当前/已发布/正在查看标记、打开时滚动到正在查看项）；版本 chip 与历史列表显示已发布版本标记
- 对话线程：当前版本 `VersionCard` 保持完整，非当前历史版本改为紧凑行（版本号/摘要/时间/查看/回滚），去掉重复说明
- 按用户选择不改后端接口：`GET /api/projects/:id` 仍返回现有详情结构（含各版本 HTML），本次只做交互与布局优化
- 验证：新增 `scripts/e2e/versions.py`（用回滚 API 造 27 个版本，不增加模型调用），覆盖最近版本条、更多面板搜索/空结果/已发布标记、查看旧版本固定 chip、旧版卡片紧凑化、回到当前版本、移动端适配；`pnpm lint`、`pnpm run build`、`pnpm test:e2e` 全部通过

## 发布与生产访问（2026-12-23）
- 已完成：显式发布版本快照（`publications` 表）、取消发布/重新发布复用 slug、公开访问路径 `/a/{slug}`
- 公开页使用全屏沙箱壳（复用 `lib/preview.ts` 的 CSP/appStorage/错误捕获注入，无 `allow-same-origin`）；标 `noindex`
- 数据隔离：所有者走现有 `app_data`（与预览一致），其他访客按 `app_visitor_id` 写入 `app_visitor_data`，互不影响；桥接逻辑抽取为 `components/workspace/useAppBridge.ts` 供预览和公开页共用
- 工作台预览工具栏新增发布控件：发布/重新发布、已发布版本与「有更新」提示、复制链接、打开线上页、取消发布二次确认
- 验证：`pnpm lint`、`pnpm run build`、`pnpm test:e2e`（flows/features/publish/a11y）通过；发布 e2e 覆盖访客隔离、所有者数据、显式发布、回滚不自动上线、取消/复用 slug、无效 slug、sandbox/CSP

## 工作台交互深化（2026-12-22）
- 已完成：三栏布局（项目导航 / 对话线程 / 预览画布）+ 移动端对话/预览切换；左侧项目栏可折叠为图标栏（记住状态），折叠后对话与预览自适应加宽；引入 Ant Design X + antd + lucide-react
- 对话线程：从 messages/runs/versions 还原轮次；计划检查清单可编辑/增删/重新规划；ThoughtChain 执行过程可折叠；版本产物卡片（查看/回滚）与预览版本时间线、历史版本提示、回滚确认对话框
- 统一 Composer：Enter 发送、Shift+Enter 换行、停止按钮、失败草稿恢复、修改建议；首页欢迎区 + 预置项目卡片 + 示例需求
- 后端增量：`runs.steps` 持久化（执行步骤与确认后的计划）；`GET /api/projects/:id` 返回 runs 与版本元数据；项目列表返回版本数与更新时间
- 验证：`pnpm lint`、`pnpm run build`、`pnpm test:e2e`（flows/features/a11y，含 axe WCAG AA 扫描、键盘焦点、移动端视口）通过；真实模型冒烟（生成 → 修改 → 回滚 → 刷新还原）通过

## 第 2 步验证
    curl -X POST http://127.0.0.1:3000/api/projects -H 'content-type: application/json' -d '{"prompt":"测试"}'
返回带 `id` 的 JSON 即通过。

## README 要写
实现思路、关键取舍（含为何选 TypeScript）、完成与未完成项、示例需求的成功率/耗时/花费、本地运行步骤、扩展优先级。
