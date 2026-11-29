FROM node:22-alpine
WORKDIR /app
COPY server ./server
COPY public ./public
COPY apps ./apps
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080 \
    NODE_NO_WARNINGS=1
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "server/server.js"]
