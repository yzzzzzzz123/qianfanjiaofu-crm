ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE}

ENV NODE_ENV=production TZ=Asia/Shanghai
WORKDIR /app

# No npm install: this application has no runtime npm dependencies.
COPY --chown=node:node package.json app.js server.js ./
COPY --chown=node:node lib/ ./lib/
COPY --chown=node:node config/ ./config/
COPY --chown=node:node public/ ./public/
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8081
CMD ["node", "app.js"]
