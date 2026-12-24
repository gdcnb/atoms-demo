# Atoms Demo

AI 应用生成器：输入需求 → 智能体生成单文件 HTML 应用 → 网页内预览、对话修改、版本回滚。无需注册。

## 接手先读
1. `docs/progress.md`：做到哪了、下一步是什么
2. `docs/design.md`：设计与关键决定

## 技术栈
Next.js 16（App Router，已开启 `cacheComponents`）+ TypeScript + Tailwind 4；SQLite 用 Node 内置 `node:sqlite`；
包管理 pnpm；本地和服务器用 Node 24。Next 版本较新，写代码前查阅 `node_modules/next/dist/docs/`。

## 命令
    pnpm install --frozen-lockfile
    pnpm dev
    pnpm run build
    pnpm test:unit             # 秒级单元测试（L0）
    pnpm test:e2e:changed      # 按 git 改动选 e2e（受影响脚本 + smoke）
    pnpm test:e2e:smoke        # 9 个核心链路场景
    pnpm test:e2e:l1           # L1：按改动选测（提交/push 默认档，见 docs/testing-gates.md）
    pnpm test:e2e:l2           # L2：全量 58 个场景（合并 dev→main / 部署前必须）
    pnpm test:e2e              # 全量 58 个场景；支持 --list/--only/--grep/--failed/--level 等，见 --help
    bash scripts/install-hooks.sh   # 安装测试门禁钩子（pre-commit=L0，pre-push=L1；每人一次）
服务器更新（2 核 2G）：
    npm run deploy
    # 等价于 scripts/deploy.sh：git pull --ff-only → pnpm install --frozen-lockfile → NODE_OPTIONS=--max-old-space-size=1536 pnpm run build → pm2 restart atoms
    # 可通过 PM2_APP=自定义名称 指定 PM2 应用名
环境变量见 `.env.example`。

## 不要推翻的决定
- 全 TypeScript，不引入 Python 后端、容器或智能体框架
- 生成物是单文件 HTML，零外部依赖
- 预览 iframe 不给 `allow-same-origin`
- 版本不可变，回滚 = 复制旧版本为新版本
- 应用数据跟项目走，不跟版本走

## 约定
- 在 `dev` 分支开发；每完成一步，代码和 `docs/progress.md` 在同一次提交里更新
- 测试门禁（分级详见 `docs/testing-gates.md`）：提交前跑 L0（钩子自动），推送前跑 L1（钩子自动，紧急 `--no-verify` 可跳过）；**合并 dev→main 或 `npm run deploy` 前必须跑 L2**（`pnpm test:e2e:l2`）；部署后建议手动做一次 L3 真实模型冒烟
- 仓库是公开的：不提交密钥、`.env`、服务器地址、个人信息

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
