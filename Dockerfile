FROM node:24-bookworm-slim

# Install system FFmpeg, Python + yt-dlp, and fonts for Canvas Now Playing cards
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-pip \
    fontconfig \
    fonts-dejavu-core \
    ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV NODE_OPTIONS="--max-old-space-size=320"
EXPOSE 3000

CMD ["node", "src/index.js"]
