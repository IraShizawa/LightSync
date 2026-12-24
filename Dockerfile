FROM node:24-bookworm-slim
WORKDIR /app
RUN chown node:node /app
COPY --chown=node:node package.json package-lock.json ./
USER node
RUN npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node Server ./Server
ENV PORT=8787 LIGHTSYNC_BIND_HOST=0.0.0.0
EXPOSE 8787
CMD ["npm","run","cloud"]
