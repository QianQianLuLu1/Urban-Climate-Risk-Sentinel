# 本地容器化交付（可重复构建的运行环境，非部署必需品；不涉及任何托管平台配置）
# 构建：docker build -t earth-showroom:local .
# 运行（在线模式）：docker run --rm -p 8787:8787 earth-showroom:local
# 运行（离线演示）：docker run --rm -p 8787:8787 -e GE_OFFLINE=1 earth-showroom:local
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app

# 仅复制运行必需文件（.dockerignore 排除 .env* / .git / work/ / 文档 / 单文件预览版）
COPY package.json serve.mjs index.html ./
COPY supabase/functions ./supabase/functions
COPY data ./data
COPY vendor ./vendor
COPY src/locales ./src/locales

# node 官方镜像自带非 root 用户 node
USER node
EXPOSE 8787

# 健康检查同时验证 / 与健康接口 /api/health
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "Promise.all([fetch('http://127.0.0.1:8787/'),fetch('http://127.0.0.1:8787/api/health')]).then(([a,b])=>process.exit(a.ok&&b.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node","serve.mjs"]
