FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
LABEL org.opencontainers.image.revision="962b3ea0e91f619168b0a5613005e833051a2802"
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json server.js mailer.js ./
COPY --chown=node:node auth ./auth
COPY --chown=node:node db ./db
COPY --chown=node:node routes ./routes
COPY --chown=node:node services ./services
COPY --chown=node:node utils ./utils
COPY --chown=node:node workers ./workers
USER node
CMD ["node", "server.js"]
