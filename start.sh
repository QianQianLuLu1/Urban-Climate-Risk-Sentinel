#!/usr/bin/env sh
# 世界城市 · 八城地球互动展厅 —— 本地启动脚本（macOS / Linux）
# 用法：./start.sh [--offline]
#   默认在线模式（真实上游数据）；--offline 进入离线演示模式（data/samples 冻结样例、零外联，
#   页面顶部显示"离线演示模式"横幅）。端口默认 8787，可用环境变量 PORT 覆盖。
set -e
cd "$(dirname "$0")"
MODE=online
OFFLINE_ARG=""
for a in "$@"; do
  case "$a" in
    --offline|-o) MODE=offline; OFFLINE_ARG="--offline" ;;
    -h|--help) echo "用法: ./start.sh [--offline]"; exit 0 ;;
    *) echo "[start] 未知参数: $a（支持 --offline）" >&2; exit 1 ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "[start] 未找到 Node.js，请先安装 Node.js 18 及以上版本：https://nodejs.org/zh-cn" >&2
  exit 1
fi
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "[start] Node 版本过低（$(node -v)），需要 18 及以上" >&2
  exit 1
fi

PORT="${PORT:-8787}"
[ -f .env ] && echo "[start] 已检测到 .env（serve.mjs 启动时自动加载；密钥仅服务端内存使用，不落盘不写日志）"
echo "[start] Node $(node -v) · 模式: $MODE · http://localhost:$PORT"

node serve.mjs $OFFLINE_ARG &
PID=$!
trap 'kill $PID 2>/dev/null' EXIT INT TERM
i=0
while [ $i -lt 40 ]; do
  if node -e "fetch('http://127.0.0.1:$PORT/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "[start] 就绪，正在打开浏览器…（Ctrl+C 停止服务）"
    open "http://localhost:$PORT" 2>/dev/null || xdg-open "http://localhost:$PORT" 2>/dev/null || true
    break
  fi
  i=$((i+1)); sleep 0.5
done
wait $PID
