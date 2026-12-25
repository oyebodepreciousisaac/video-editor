FROM node:24-bookworm-slim AS base

# System dependencies: ffmpeg for video processing, fontconfig + DejaVu for drawtext captions
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    fontconfig \
    fonts-dejavu-core \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable

WORKDIR /app

# Install dependencies first for better Docker layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Copy source and build CLI + library + Vite web UI
COPY . .
RUN pnpm build

# Default workspace inside container (mount a persistent volume here in production)
ENV MAKEMYCLIP_WORKSPACE=/data/workspace
RUN mkdir -p /data/workspace

ENV HOST=0.0.0.0
ENV PORT=5573
EXPOSE 5573

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5573) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/cli.js", "ui"]
