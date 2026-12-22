#!/usr/bin/env bash
# 生产环境更新脚本：拉取代码 → 安装依赖 → 构建 → 重启 PM2 应用
# 用法：npm run deploy（或 pnpm run deploy）
# 可选环境变量：PM2_APP 指定 PM2 应用名，默认 atoms
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> 拉取最新代码"
git pull --ff-only

echo "==> 安装依赖"
pnpm install --frozen-lockfile

echo "==> 构建生产包"
NODE_OPTIONS=--max-old-space-size=1536 pnpm run build

echo "==> 重启 PM2 应用"
pm2 restart "${PM2_APP:-atoms}"

echo "==> 部署完成"
