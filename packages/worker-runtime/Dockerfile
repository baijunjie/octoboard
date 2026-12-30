# BuildKit selects only the stage matching the context (portable package or Git checkout).
ARG ARTIFACT=prebuilt
FROM scratch AS prebuilt
COPY workerd worker.mjs entry.mjs peer.mjs limits.mjs service.capnp /out/

FROM node:24-bookworm-slim AS checkout
WORKDIR /build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ patches/
COPY packages/worker-runtime/ packages/worker-runtime/
COPY apps/direct-worker/ apps/direct-worker/
COPY apps/push-worker/ apps/push-worker/
COPY apps/mcp-relay/ apps/mcp-relay/
ARG SERVICE
ARG TARGETARCH
ARG RELAY_ORIGIN
ARG RELAY_ZONE
RUN corepack enable && pnpm --filter @octoboard/worker-runtime --filter @octoboard/direct-worker install --frozen-lockfile --ignore-scripts \
    && node packages/worker-runtime/scripts/package.mjs "$SERVICE" "$TARGETARCH" ${RELAY_ORIGIN:+--relay-settings} \
    && mv packages/worker-runtime/dist/"$SERVICE"-* /out

FROM ${ARTIFACT} AS bundle
FROM debian:bookworm-slim
WORKDIR /srv
COPY --from=bundle --chmod=0555 /out/workerd /usr/local/bin/workerd
COPY --from=bundle /out/worker.mjs /out/entry.mjs /out/peer.mjs /out/limits.mjs /out/service.capnp ./
RUN mkdir /state && chown 65532:65532 /state
USER 65532:65532
ENTRYPOINT ["workerd", "serve", "-I/run/credentials", "--directory-path=storage=/state", "service.capnp"]
