# The sandbox for generated tests (docs/adr/0019-bug-to-tests-agent.md): a copy of tv-web and
# what its tests need, with its dependencies. Built by `npm run bugtests:check`, from the repo root:
#   docker build -f agents/sandbox/Dockerfile -t matchday/bug-tests-sandbox .
# The build has a network and runs no generated code. The containers have no network, no mounts and
# no variables of the host (src/bug-tests/sandbox.ts). Dockerfile.dockerignore is an allow-list.
FROM node:24-bookworm-slim
ENV PUPPETEER_SKIP_DOWNLOAD=true
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json eslint.config.mjs ./
COPY tv-web/package.json tv-web/
COPY test-plan/parity/package.json test-plan/parity/
RUN npm ci --workspace @matchday/tv-web --workspace @matchday/parity --include-workspace-root \
      --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY test-plan test-plan
COPY tools/net-switch tools/net-switch
COPY tv-web tv-web
COPY agents/sandbox/runner.mjs /runner/runner.mjs
COPY agents/sandbox/tsconfig.generated.json tv-web/tsconfig.generated.json
# The runner writes the patched source and the generated tests, in the container's own layer.
RUN mkdir -p tv-web/test/generated reports && chown -R node:node tv-web/src tv-web/test reports
USER node
WORKDIR /repo/tv-web
CMD ["node", "/runner/runner.mjs"]
