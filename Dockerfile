FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY config ./config
COPY public ./public
COPY scripts ./scripts
COPY src ./src
# The database, the uploaded pictures and the daily copies live here. Mount a volume on it.
ENV NODE_ENV=production DATA_DIR=/data PORT=3800
EXPOSE 3800
# --max-old-space-size leaves room for the pictures, which are worked on outside the heap
CMD ["node", "--max-old-space-size=1536", "src/main.ts"]
