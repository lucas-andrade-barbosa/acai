# Build from the repository root: docker build -f server/Dockerfile -t acai-server .
FROM node:24-alpine AS deps
WORKDIR /srv
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY server/package.json server/
RUN npm ci --workspace @acai/server --include-workspace-root=false --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-alpine
ENV NODE_ENV=production ACAI_HOST=0.0.0.0 ACAI_DATA=/data
WORKDIR /srv
COPY --from=deps /srv/node_modules node_modules
COPY server/package.json server/
# Node runs the TypeScript sources directly: there is nothing to compile
COPY server/src server/src
RUN mkdir /data && chown node:node /data
USER node
WORKDIR /srv/server
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "src/main.ts"]
