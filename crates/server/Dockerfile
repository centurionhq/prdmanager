# syntax=docker/dockerfile:1.7
# PRD-050 (WO-1367): the image of the server. Built with the repository root as context:
# `docker build -f crates/server/Dockerfile .`
#
# One image, two processes: `prdm-server` (CMD) and `prdm-collab`, which writes the collaborative documents. Both
# talk over loopback, so run the second one in the network namespace of the first
# (`--network container:<server>`, or `network_mode: "service:<server>"` in Compose) and give both the same
# PRDM_COLLAB_INTERNAL_SECRET.
#
# Also needed at run time: DATABASE_URL, BETTER_AUTH_SECRET, PRDM_PUBLIC_URL, FALKORDB_PASSWORD (FALKORDB_HOST with
# PRDM_ALLOW_REMOTE_FALKORDB=1 when it is another container) and SMTP_*. The schema: `prdm-server migrate` with
# DATABASE_MIGRATION_URL.
#
# There is no browser: drawing needs bubblewrap inside a systemd user scope, which a container does not have, so
# exports as images stay disabled.
#
# Bases pinned by digest; re-resolve with `docker pull <tag> && docker inspect --format '{{index .RepoDigests 0}}' <tag>`.
ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:2fe369e969550cde8e867afc3fe370b260140cab4a23d467074295b42163d553
ARG RUST_IMAGE=rust:1.101.0-slim-bookworm@sha256:caa025454039d15b7ee1b7b546feda744fd691614fb9a9299c92b33459e0d7de
ARG RUNTIME_IMAGE=debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

FROM ${NODE_IMAGE} AS app
WORKDIR /repo
COPY . .
RUN npm ci && npm run build && npm run build --workspace=@prdm/app

FROM ${RUST_IMAGE} AS server
# jemalloc builds with make.
RUN apt-get update && apt-get install -y --no-install-recommends make && rm -rf /var/lib/apt/lists/*
WORKDIR /repo
COPY . .
RUN cargo build --release --locked -p prdm-server

FROM ${RUNTIME_IMAGE} AS runtime
# git serves the plugin marketplace; the certificates are for what goes out over TLS.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 1000 --create-home prdm
WORKDIR /app
COPY --from=server /repo/target/release/prdm-server /repo/target/release/prdm-collab /usr/local/bin/
COPY --from=app /repo/packages/app/dist ./packages/app/dist
COPY --chown=prdm:prdm plugins ./plugins
RUN chown prdm:prdm /app
USER prdm
# The marketplace publishes what is committed: a repository of its own, with `plugins/` only.
RUN git init --quiet && git add plugins \
  && git -c user.name=prdm -c user.email=prdm@localhost commit --quiet -m plugins

ENV NODE_ENV=production \
    PRDM_GATEWAY_LISTEN=0.0.0.0:4601
# 4602 serves design previews, with PRDM_PREVIEW_URL and PRDM_GATEWAY_PREVIEW_LISTEN=0.0.0.0:4602.
EXPOSE 4601 4602
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 CMD ["prdm-server", "smoke-check"]
CMD ["prdm-server"]
