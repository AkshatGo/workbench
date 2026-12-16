# Build from the repo root: docker build -f apps/server/Dockerfile .
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/licence ./packages/licence
COPY apps/server ./apps/server
# Only the server and the licence package: no agent SDK, no Electron.
RUN npm ci --omit=dev --no-audit --no-fund -w @workbench/server -w @workbench/licence && npm cache clean --force
USER node
EXPOSE 8787
CMD ["npx", "tsx", "apps/server/src/main.ts"]
