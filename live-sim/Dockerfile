# live-sim image. Build from the repo root (it needs the root package-lock.json):
#   docker build -f live-sim/Dockerfile -t matchday/live-sim .
# Set LIVE_SIM_HOST=0.0.0.0 to reach it from outside the container.

# ---- build: compile TypeScript with the workspace's dev dependencies
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY live-sim/package.json live-sim/
COPY vote-service/package.json vote-service/
RUN npm ci --workspace live-sim --include-workspace-root --ignore-scripts --no-audit --no-fund
COPY live-sim/tsconfig.json live-sim/tsconfig.build.json live-sim/
COPY live-sim/src live-sim/src
RUN npm run build --workspace live-sim

# ---- runtime: production dependencies of live-sim only
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY live-sim/package.json live-sim/
COPY vote-service/package.json vote-service/
RUN npm ci --workspace live-sim --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /app/live-sim/dist live-sim/dist
COPY live-sim/scenarios live-sim/scenarios

USER node
WORKDIR /app/live-sim
EXPOSE 4000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=5 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.LIVE_SIM_PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
