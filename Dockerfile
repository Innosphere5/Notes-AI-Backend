FROM node:20-alpine AS base
WORKDIR /app

# sharp native deps on Alpine
RUN apk add --no-cache vips-dev fftw-dev build-base python3

COPY package*.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache vips

ENV NODE_ENV=production
COPY --from=base /app/node_modules ./node_modules
COPY package*.json ./
COPY src ./src
COPY migrations ./migrations

USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
