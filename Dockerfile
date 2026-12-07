FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node server.js ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir -p /app/data/management /app/data/lyrics /music \
    && chown -R node:node /app/data /music
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3080 MUSIC_DIR=/music
EXPOSE 3080
USER node
CMD ["node", "server.js"]
