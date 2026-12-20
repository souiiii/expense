FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY lib ./lib
COPY public ./public
COPY server.js ./
ENV NODE_ENV=production HOST=0.0.0.0 KHAATA_STORAGE=neon
USER node
CMD ["node", "server.js"]
