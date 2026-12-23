FROM debian:bookworm-slim AS whisper-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    curl \
    git \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Build whisper-cli as a static binary so it runs cleanly in the slim runtime image
RUN git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git /tmp/whisper.cpp \
  && cmake -S /tmp/whisper.cpp -B /tmp/whisper.cpp/build -DBUILD_SHARED_LIBS=OFF \
  && cmake --build /tmp/whisper.cpp/build --target whisper-cli -j"$(nproc)" \
  && cp /tmp/whisper.cpp/build/bin/whisper-cli /usr/local/bin/whisper-cli \
  && mkdir -p /opt/whisper \
  && curl -L -sS -o /opt/whisper/ggml-base.en.bin \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin \
  && rm -rf /tmp/whisper.cpp

FROM node:24-bookworm-slim AS base

# System dependencies: ffmpeg for video processing, fontconfig + DejaVu for drawtext captions
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    fontconfig \
    fonts-dejavu-core \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Copy static whisper-cli binary and English base model
COPY --from=whisper-builder /usr/local/bin/whisper-cli /usr/local/bin/whisper-cli
COPY --from=whisper-builder /opt/whisper/ggml-base.en.bin /opt/whisper/ggml-base.en.bin

ENV MAKEMYCLIP_WHISPER_PATH=/usr/local/bin/whisper-cli
ENV MAKEMYCLIP_WHISPER_MODEL=/opt/whisper/ggml-base.en.bin

RUN corepack enable

WORKDIR /app

# Install dependencies first for better Docker layer caching
COPY package.json pnpm-lock.yaml ./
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
