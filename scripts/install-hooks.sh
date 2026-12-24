#!/usr/bin/env bash
# 安装测试门禁钩子（.git/hooks 不随仓库分发，每人手动执行一次；重复执行 = 覆盖更新）。
#   pre-commit → L0（pnpm test:unit，约 15s）
#   pre-push   → L1（pnpm test:e2e:l1，按改动选测）
# 卸载：rm .git/hooks/pre-commit .git/hooks/pre-push
set -e

ROOT="$(git rev-parse --show-toplevel)"
for hook in pre-commit pre-push; do
  cp "$ROOT/scripts/git-hooks/$hook" "$ROOT/.git/hooks/$hook"
  chmod +x "$ROOT/.git/hooks/$hook"
  echo "已安装 .git/hooks/$hook"
done
echo "完成。合并 dev→main / 部署前记得跑 L2：pnpm test:e2e:l2"
