FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY package.json /app/package.json
COPY frontend/ ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app

# iputils/libcap: o monitor de VPN usa o binário `ping` (CAP_NET_RAW) mesmo rodando como `node`.
RUN apk add --no-cache tzdata iputils libcap \
 && setcap cap_net_raw+ep "$(command -v ping)"
ENV TZ="America/Sao_Paulo"

COPY backend/package*.json ./backend/
WORKDIR /app/backend
RUN npm ci --omit=dev --ignore-scripts

COPY backend/ ./
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

EXPOSE 3001

USER node
CMD ["node", "server.js"]
