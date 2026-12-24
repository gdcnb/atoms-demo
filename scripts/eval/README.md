# 修复收敛评测（scripts/eval）

用于阶段一基线和阶段二前后对比：固定 6 个案例（5 类问题），用真实模型跑“用户反馈 → 自动修复”最多两轮，由独立浏览器判定“问题是否真正消失”，并单独记录是否保存了新版本。

## 运行

```bash
# 先停止本地 dev server（避免 .next 构建冲突）；需要 .env.local 中配置真实模型
pnpm eval:repair -- --runs 3 --label "阶段一基线（dev 5c436fc，deepseek-flash）"

# 已构建过可跳过构建
pnpm eval:repair -- --skip-build --runs 3

# 只验证用例起始状态确实不满足通过条件，不调用模型
pnpm eval:repair -- --validate-only

# 只跑部分案例（调试用）
pnpm eval:repair -- --skip-build --runs 1 --case state-checkout-typing --timeout 240
```

- `scripts/eval/run.mjs`：读取 `.env.local`（只读取，不打印密钥/地址）→ 构建 → 用隔离临时 DB 启动应用 → 跑 `run_cases.py` → 清理。
- `scripts/eval/run_cases.py`：Playwright 驱动真实工作台；每个案例每轮通过对话输入发送用户反馈，等任务结束（含内部自动修复候选），读取该轮最新候选（没有候选则当前版本），交给独立 oracle 判定。
- `scripts/eval/oracles.py`：独立通过条件执行器；不调用产品验收流程/报告，在干净浏览器上下文中给候选 HTML 注入隔离的 `window.appStorage`（localStorage 支撑 reload 持久化检查），记录页面未捕获错误。
- `scripts/eval/cases/`：6 个固定案例（布局遮挡 2、交互无反应 1、运行报错 1、数据丢失 1、计算/状态错误 1）：
  - `layout-wheel-labels`（脱敏自历史转盘项目的 v1：转盘奖项文字被扇区遮挡）
  - `layout-wheel-v4`（脱敏自历史转盘项目的 v4：转盘奖项文字被相邻扇区部分覆盖）
  - `interaction-mobile-overlay`（合成：手机端提交按钮被底部浮层遮挡）
  - `runtime-legacy-data`（合成：读取旧格式预算数据时页面报错）
  - `data-loss-legacy`（合成：升级后旧格式笔记显示空白）
  - `state-checkout-typing`（脱敏自历史电商项目的 v1：结算页输入手机号自动跳回首页）
  - 历史案例只保留应用 HTML、用户原话与验收流程/结果（不含项目/用户标识或个人信息）。

## 口径

- 一轮 = 用户发送一次反馈后，系统内部允许自动补丁/修复候选直到任务结束；最多两轮用户反馈。
- `fixed`（用户可见问题真正消失）= 独立 oracle 在该轮结束时**当前已保存版本**上通过；`passRound` 为第 1 或第 2 轮。
- `candidateFixed` = 独立 oracle 在该轮最新候选（没有候选则当前版本）上通过；候选修好但未保存/未成为当前版本单独计数。
- `savedVersion` = 该轮是否保存了新版本；保存成功不等于问题修好，且“候选修好但未交付”单独计数。
- “两轮内修好”按 `fixed`（用户当前版本可用）为主口径，同时报告候选修好率；若一轮候选修好但未保存，第二轮会重新发送追问（等价用户刷新后继续反馈）。
- 每轮耗时从点击发送到任务状态落定；token 来自该轮所有新 run 的 `usage_log`（prompt+completion，包含补丁/修复/流程编译/诊断等调用，如存在）。
- 失败/超时/报错均计入未修好，并保留原因，不静默跳过。
- 报告输出到 `docs/eval/baseline.json` 与 `docs/eval/baseline.md`（可用 `--out-json`/`--out-md` 覆盖）；不包含密钥、服务器地址或个人信息。

## 用例字段

每个 `cases/*.json` 包含 `id`、`category`、`requirement`、`userPrompt`、`followUpPrompt`、`startingHtml`、`startingFlows`、可选 `startingReport`、`oracle`。`oracle` 支持：

- `texts_visible`：检查 `selector` 匹配的元素中每个 `texts` 文字都实际绘制可见（Range 多点采样 + `elementFromPoint`，覆盖/裁切/出界都算失败）。
- `elements_visible`：检查 `selector` 匹配的所有元素（至少 `minCount` 个）内文字都完整可见；用于重复文案（如 8 个奖项）。
- `actions`：通用操作序列（`fill`/`click`/`type`/`press`/`expectText`/`expectVisible`/`expectHidden`/`expectValue`/`reload`/`wait`/`assertNoErrors`）；支持 `viewport`（如手机 390×844）、`preloadStorage`（首次加载预置旧数据）与 `requireNoErrors`。
- `interaction_adds_text` / `element_text_contains`：兼容基础合成案例的简写。

新增案例时请先跑 `--validate-only` 确认起始版本确实不满足通过条件，再纳入真实模型评测。
