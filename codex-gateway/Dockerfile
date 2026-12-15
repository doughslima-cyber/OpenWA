FROM node:22-slim
# O binário do Codex usa os certificados do sistema para falar com a OpenAI;
# a imagem slim não os traz (o Node tem os próprios).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY *.js ./
# /data é o volume com a credencial cifrada; o processo roda como `node`.
RUN mkdir -p /data && chown node:node /data
ENV NODE_ENV=production CODEX_HOME=/tmp/codex-home CODEX_AUTH_FILE=/data/codex-auth.json
USER node
EXPOSE 8080
CMD ["node", "server.js"]
