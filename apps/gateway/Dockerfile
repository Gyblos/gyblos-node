FROM node:24.22.1-bookworm-slim AS build
ENV CI=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN corepack enable && corepack prepare pnpm@10.12.1 --activate
WORKDIR /srv
COPY . .
RUN pnpm --filter @gyblos/gateway... install --frozen-lockfile --ignore-scripts
WORKDIR /srv/apps/gateway
RUN node --import tsx scripts/connector.ts

FROM node:24.22.1-bookworm-slim
ENV GYBLOS_CONTAINER=1 GYBLOS_HOME=/data NODE_ENV=production
WORKDIR /srv
COPY --from=build /srv/apps/gateway/dist/connector ./
COPY LICENSE NOTICE ./
RUN install -d -o node -g node -m 0700 /data
USER node
VOLUME /data
STOPSIGNAL SIGTERM
ENTRYPOINT ["node","main.cjs"]
