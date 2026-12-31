#!/usr/bin/env bash
# magpie-x 一键安装：建 Python venv、装上游依赖、注册到 magpie
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/pip install -q -r vendor/x-twikit-mcp/requirements.txt
if command -v magpie >/dev/null 2>&1; then
  magpie plugin add .
  echo "已注册到 magpie，重启 magpie 后在侧边栏打开「X」页面填凭证。"
else
  echo "未找到 magpie 命令。请手动执行: magpie plugin add $(pwd)"
fi
