# Étape 1 : compiler zsign (l'outil qui signe réellement les IPA)
FROM debian:bookworm-slim AS zsign
RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ make git ca-certificates pkg-config libssl-dev zlib1g-dev libminizip-dev \
 && rm -rf /var/lib/apt/lists/*
RUN git clone --depth 1 https://github.com/zhlynn/zsign.git /zsign \
 && cd /zsign/build/linux && make clean && make

# Étape 2 : l'application web
FROM node:20-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    libssl3 zlib1g libminizip1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=zsign /zsign/bin/zsign /usr/local/bin/zsign
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY index.html ./
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
