FROM node:22-bookworm-slim

WORKDIR /app

RUN install -d -o node -g node /app /app/runtime
COPY --chown=node:node package.json package-lock.json ./

USER node
RUN npm ci --registry=https://registry.npmjs.org/
COPY --chown=node:node . .

ENV HOST=0.0.0.0 \
    PORT=8787 \
    DB_PATH=/app/runtime/advisor.sqlite

EXPOSE 8787
CMD ["npm", "start"]
