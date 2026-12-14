# vote-service image. Build from the repo root (it needs the root package-lock.json):
#   docker build -f vote-service/Dockerfile -t matchday/vote-service .
# Set VOTE_HOST=0.0.0.0 to reach it from outside the container.

# ---- build: compile TypeScript with the workspace's dev dependencies
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY live-sim/package.json live-sim/
COPY vote-service/package.json vote-service/
RUN npm ci --workspace vote-service --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY vote-service/tsconfig.json vote-service/tsconfig.build.json vote-service/
COPY vote-service/src vote-service/src
RUN npm run build --workspace vote-service

# ---- runtime: production dependencies of vote-service only
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY live-sim/package.json live-sim/
COPY vote-service/package.json vote-service/
RUN npm ci --workspace vote-service --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force \
 && mkdir -p /data && chown node:node /data
COPY --from=build /app/vote-service/dist vote-service/dist

USER node
WORKDIR /app/vote-service
# The file store writes here (VOTE_STORE=file, VOTE_DATA_DIR=/data); mount a volume on it.
VOLUME ["/data"]
EXPOSE 4100
# Healthy only when it follows live-sim: a vote-service that cannot see poll state is not ready.
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.VOTE_PORT||4100)+'/health').then(r=>r.json()).then(b=>process.exit(b.live_sim==='connected'?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
