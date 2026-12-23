# Build from the repository root: docker build -f packages/webhook-watcher/Dockerfile -t feyo-webhook-watcher .
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY packages/webhook-watcher ./packages/webhook-watcher
RUN npx tsc -p packages/webhook-watcher/tsconfig.json

FROM node:22-slim
ENV NODE_ENV=production
ENV FEYO_STATE_FILE=/data/feyo-watcher-state.json
ENV FEYO_HEALTH_PORT=8788
ENV FEYO_HEALTH_HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p /data && chown -R node:node /data
COPY --from=build /app/packages/webhook-watcher/dist ./dist
VOLUME ["/data"]
USER node
EXPOSE 8788
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.FEYO_HEALTH_PORT || '8788') + '/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/packages/webhook-watcher/main.js"]
