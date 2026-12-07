FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /app

COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
COPY eval/package.json eval/package.json

RUN npm ci --ignore-scripts

COPY . .

RUN npm run build --workspace=backend && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=3001
EXPOSE 3001

USER pwuser

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/health').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "backend/dist/index.js"]
