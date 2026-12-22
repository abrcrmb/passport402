# Passport 402 web app: one Node process (Next.js) with SQLite on a persistent disk.
# Build: docker build -t passport402-web .
# Run:   docker run -p 3000:3000 -v passport_data:/data \
#          -e HOSTED_DEMO=1 -e PUBLIC_URL=https://your.host -e DEMO_AGENT_PRIVATE_KEY=0x... passport402-web

FROM node:22-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/sdk/package.json packages/sdk/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci

FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/data
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY packages/sdk ./packages/sdk
COPY deployments ./deployments
COPY --from=builder /app/apps/web/.next ./apps/web/.next
COPY apps/web/package.json apps/web/package.json
COPY apps/web/next.config.ts apps/web/next.config.ts
COPY apps/web/public ./apps/web/public

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 3000

CMD ["npm", "run", "start", "-w", "web"]
