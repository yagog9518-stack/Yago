FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/app/data PORT=8080
RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 8080
HEALTHCHECK --interval=60s CMD wget -qO- http://localhost:8080/health || exit 1
CMD ["node", "src/server.js"]
