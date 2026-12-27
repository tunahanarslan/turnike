FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.ts tsconfig.json ./
COPY src ./src
COPY web ./web
RUN npx vite build

FROM node:24-alpine AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=packages /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY src ./src
# The demo servers are in the image, so that the demo needs nothing else.
COPY demo ./demo
COPY config ./config
# A number, because Kubernetes can only check a number against runAsNonRoot.
USER 1000
EXPOSE 4200 9464
CMD ["node", "src/main.ts"]
