# 测试门禁成本评估与分级回归方案

> 数据来源：`.next/e2e-timing-history.json`（`run.mjs` 每次运行的计时落盘，保留最近 20 次）+ 一次全量 L2 基准实测。
> 本文档与 `scripts/e2e/run.mjs` 的 `--level` 实现绑定；命令以本文档为准，不要手拼参数（防漂移）。

## 一、背景与问题

e2e 从 6 套脚本增长到 8 套脚本、50 个独立场景（flows 2 / steps 7 / features 5 / verify 22 / publish 2 / versions 1 / a11y 1 / phase2 10），但测试选择长期只有"unit / 全量 / 手拼参数"几档。对最近 21 个提交回放 `--changed` 映射：**80%（16/20，含文档提交 21 个里 16 个）触发全量**，主因是 `Workspace.tsx`、`mock-llm.mjs`、`runs/route.ts` 都在"公共核心→全量"桶，而它们恰是改动最频繁的文件——"按改动选测"对典型提交形同虚设。

本方案把测试选择做成**四级门禁**：按"改哪里（路径映射）× 改多大（规模信号）× 什么事件（提交/合并/部署）"给出明确的等级与命令，并把全量从"每次提交的默认项"移到"合并/部署事件的门禁"。

## 二、成本画像（实测）

> 基准：一次 L2 全量运行（2026-12-24，50 场景全过），计时落盘于 `.next/e2e-timing-history.json`。

| 组成部分 | 实测耗时 |
| --- | --- |
| `next build`（温缓存） | 3.4s（构建不是成本大头；冷构建未实测，量级 30–60s） |
| `pnpm test:unit`（76 单测 + 5 fixture） | ~13s |
| **L2 全量合计** | **场景 708s + 构建 ≈ 11.9 分钟** |

各脚本耗时（场景数 → 用时）：

| 脚本 | 场景数 | 用时 | 说明 |
| --- | --- | --- | --- |
| verify | 22 | 370s | 最大头，62% |
| phase2 | 10 | 223s | 第二大头，31%；**verify+phase2 合计 84%** |
| steps | 7 | 50s | 慢在修改补丁/回退场景（~15s×2） |
| publish | 2 | 24s | publish-lifecycle 23s |
| versions | 1 | 18s | |
| flows | 2 | 17s | journey 15.9s |
| features | 5 | 6s | |
| a11y | 1 | 1s | |

Top 慢场景（>20s 共 11 个，合计 418s = 全量 59%）：phase2.setup-blocked 57s、phase2.no-improvement-restart 51s、verify.regression-waive-save 44s、verify.targeted-verification 43s、verify.broken-modification 43s、phase2.progressive-condition 38s、verify.reload-data-loss 35s、verify.dead-button 32s、phase2.candidate-escalation 28s、verify.multi-assertion-repair 25s……全部是"多轮修复/验收循环"类场景。

**各等级实测/推算耗时**：

| 情形 | 耗时 |
| --- | --- |
| L0（unit + fixture） | ~13s |
| 纯文档/测试脚本提交（免跑） | ~0s |
| L1：features-only 改动（features 全量 + 其余 smoke） | ~2.4min（146s） |
| L1：publish-only 改动 | ~2.7min（163s） |
| L1：工作台外壳（Workspace.tsx）改动（flows/verify/phase2/a11y 全量 + 其余 smoke） | **~11min（661s）≈ 全量** |
| smoke 9 场景 | 140s |
| L2 全量 | 708s + 构建 ≈ 11.9min |

**结论（如实）**：verify+phase2 占 84%，只要改动桶包含它们，L1 与 L2 时间几乎相同；L1 的时间收益集中在"非核心改动"（2.4–2.7min vs 12min，约 4–5x）。因此映射细化的价值不在"外壳类提交省时间"，而在：① 非核心改动 5 倍提速；② 文档/测试改动免跑；③ 明确"什么时候必须 L2"（合并/部署事件），把全量从每次提交的默认项移走；④ smoke 兜底与规模/核心提示让漏测风险显式化。真正能把"外壳类提交"也提速的手段是场景级映射与拆分 verify/phase2 慢场景（见第七节）。

## 三、分级门禁

| 等级 | 内容 | 命令 | 触发时机 | 预期耗时 |
| --- | --- | --- | --- | --- |
| **L0 quick** | 单元测试 + 探针 fixture | `pnpm test:unit` | 每次提交（pre-commit 钩子自动） | ≤15s |
| **L1 changed** | L0 + 按改动选测（受影响脚本全场景 + 其余脚本 smoke） | `pnpm test:e2e:l1` | 代码提交默认档；pre-push 钩子自动；小改动到此为止 | 0–11min：免跑 0s / 非核心改动 ~2.5min / 外壳改动 ~11min（≈全量） |
| **L2 full** | L0 + 全量 50 场景 | `pnpm test:e2e:l2` | 合并 dev→main 前、部署前；命中公共核心（mock-llm/数据层/依赖/schema）或改动 >500 行 | ~12min |
| **L3 release**（手动可选） | 真实模型冒烟：1 次生成 + 1 次修改走真实验收（计真实 token） | `pnpm eval:repair`（或手动走一遍生成+修改） | 生产部署后建议跑一次，不强制 | ~2–5min + 约 1–2 万 tokens |

等级判断规则（`run.mjs --level 1` 会自动提示）：

1. 改动命中公共核心/未映射路径 → 自动按全量跑并提示 **建议 L2**；
2. 改动总行数（新增+删除）>500 → 提示 **建议补充 L2**；
3. 其余改动 → L1 即充分；合并/部署前无论如何都要 L2。

### 各等级的漏测风险（如实说明）

- **L0**：只覆盖纯逻辑（归属/补丁/校验/结论计算），不覆盖任何浏览器行为。
- **L1**：受影响脚本跑全场景，其余脚本只跑 smoke（9 个核心链路）——跨模块的间接回归靠 smoke 兜底；steps/versions/phase2 目前没有 smoke 场景，改动 WorkSpace 类外壳时这三个脚本的兜底为空（见第五节审视）。
- **L2**：50 场景全量，但仍是 mock 模型——真实模型行为（生成质量、收敛性）不在覆盖内，那是 L3 的职责。

## 四、落地改动

- `scripts/e2e/run.mjs`：`--level 1|2`（L1=按改动选测 + 规模/核心提示；L2=全量门禁）；构建耗时与场景耗时落盘 `.next/e2e-timing-history.json`（每次运行追加，保留最近 20 次）。
- `scripts/e2e/common.py`：每个场景耗时写入结果 payload（`durations`/`sec`），供落盘聚合。
- `scripts/e2e/impact.mjs`：`Workspace.tsx`、`workspace/types.ts` 从"全量"降为"flows/verify/phase2/a11y 全场景 + 其余 smoke"；hook 脚本文件归入免测清单。
- `package.json`：新增 `test:e2e:l1` / `test:e2e:l2` 别名。
- `scripts/git-hooks/pre-commit`（L0）、`pre-push`（L1，与 upstream 比较）、`scripts/install-hooks.sh`（安装器，重复执行=覆盖更新；`.git/hooks` 不随仓库分发，每人装一次）。

## 五、回放验证与 smoke 集合审视

### 映射细化前后对比（最近 21 个提交回放）

| 指标 | 细化前 | 细化后 |
| --- | --- | --- |
| 触发全量 | 16/20（80%） | 13/21（62%） |
| 定向选测 | 4 | 7 |
| 免跑（纯文档/测试） | 1 | 1 |

剩余全量提交的触发文件全部是**真正全局**的：`scripts/mock-llm.mjs`（6 次，所有场景的夹具）、`lib/runs.ts` + `runs/route.ts`（4 次，候选/版本数据层）、`lib/projects.ts`（2 次，项目详情接口）、`package.json`（1 次，依赖）。继续降级它们属于"拿漏测换时间"，不做——`Workspace.tsx`/`types.ts` 这类"高频改动 + 局部性改动"的降级已经把非全局改动全部捞出来，剩余的全量是诚实的。

### smoke 集合审视（9/50）

smoke 是 L1 对"未受影响脚本"的兜底。当前 9 个：flows.journey、features.seed-copy-data、features.runtime-error-repair、verify.dead-button、verify.broken-modification、verify.partial-pass、verify.verifier-misjudge、verify.manual-stop、publish.publish-lifecycle。

结论：**维持 9 个不变**（实测合计 140s，是每次 L1 的兜底成本）。steps/versions/phase2 没有 smoke 场景是已知不对称——但这三个脚本在自身路径被改动时会全场景跑（映射保证），仅当"外壳类改动间接影响它们"时兜底为空；这类跨模块影响目前由 flows.journey（全链路）覆盖大半。若后续发现 L1 漏测案例，优先给 steps 加一个 smoke（`slow-progress` 实测 7.1s）再重评。（本轮不改测试内容本身。）

## 六、使用指南

```bash
# 安装钩子（一次性；团队每人装一次）
bash scripts/install-hooks.sh

# 日常：commit 自动跑 L0；push 自动跑 L1（紧急可 git push --no-verify）
# 手动：pnpm test:e2e:l1 ｜ pnpm test:e2e:l2 ｜ pnpm test:e2e -- --level 1 --base main

# 合并 dev→main / npm run deploy 前：必须 L2
pnpm test:e2e:l2

# 部署后（可选，真实模型冒烟，计 token）：1 次生成 + 1 次修改走验收
pnpm eval:repair -- --validate-only   # 或直接跑固定用例集
```

成本仪表盘：每次运行后看 `.next/e2e-timing-history.json`，或 `node -e` 简单聚合各脚本最近耗时。

## 七、后续演进（暂不做）

1. **拆分/加速慢场景**（成本画像的直接推论）：11 个 >20s 场景占 59% 时间，全是"多轮修复/验收循环"类；verify+phase2 合计 84%。把 verify.py（22 场景 370s）按主题拆成两个脚本（如 verify-gate / verify-ux），即可让部分改动只跑一半 verify；对 phase2 的修复循环场景检查可否缩短轮询/超时参数。这是比映射细化更大的时间杠杆。
2. **数据驱动调级**：积累"L1 通过但 L2 失败"的逃逸案例，回填影响映射与 smoke 集合；当前尚无逃逸数据，先静态分级。
3. **场景级映射**：从"脚本级"细化到"场景级"（影响分析再省一半时间）；需先为每个场景标注覆盖路径，成本高。
4. **CI 门禁**：仓库当前无 CI；若将来引入，把 L2 挂到合并事件自动执行。
