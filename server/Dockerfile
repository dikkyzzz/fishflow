FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY index.mjs store.mjs permissions.mjs ./

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV TASKFLOW_SERVER_DB=/data/fishflow-server.db

# Mount a persistent disk at /data on Render/Railway/Fly/VPS so SQLite survives restarts.
VOLUME ["/data"]

EXPOSE 8787

CMD ["node", "index.mjs"]
