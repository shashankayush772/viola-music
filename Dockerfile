FROM node:24-bookworm-slim

# Fonts & CA certs for Canvas Now Playing cards (audio is offloaded to Lavalink v4 over TCP/WSS!)
RUN apt-get update && apt-get install -y --no-install-recommends \
    fontconfig \
    fonts-dejavu-core \
    ca-certificates \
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
