FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production DATA_DIR=/app/data
# git é necessário para algumas dependências do Baileys
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
RUN mkdir -p /app/data
EXPOSE 3000
CMD ["node", "src/server.js"]
