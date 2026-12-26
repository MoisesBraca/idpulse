FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.js relay.js ./
COPY public ./public

RUN mkdir -p /app/data

EXPOSE 4000

CMD ["node", "server.js"]
