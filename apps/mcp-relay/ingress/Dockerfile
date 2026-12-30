FROM node:24-bookworm-slim
WORKDIR /srv
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ patches/
COPY apps/mcp-relay/package.json apps/mcp-relay/
RUN corepack enable && pnpm --filter @octoboard/mcp-relay install --prod --frozen-lockfile --ignore-scripts
COPY apps/mcp-relay/ingress/*.mjs apps/mcp-relay/ingress/
COPY apps/mcp-relay/src/protocol.mjs apps/mcp-relay/src/
USER 65532:65532
ENTRYPOINT ["node", "apps/mcp-relay/ingress/main.mjs"]
