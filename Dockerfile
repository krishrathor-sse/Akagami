# Akagami rule engine — multi-stage Alpine image.
#
# Required env at runtime:
#   DATABASE_URL  postgres://user:pass@host:5432/db?schema=public
#   PORT          (optional, defaults to 3000)
#
# Build:  docker build -t akagami .
# Run:    docker run --rm -p 3000:3000 -e DATABASE_URL=... akagami

# ============================================================================
# Stage 1: install all deps, generate Prisma client (with musl engine)
# ============================================================================
FROM oven/bun:1.3-alpine AS builder

WORKDIR /app

# Bun's binary needs libstdc++; Prisma engine needs openssl + ca-certs to
# even run `prisma generate`.
RUN apk add --no-cache libstdc++ openssl ca-certificates

# Install everything (incl. devDeps like @types/*) for a complete dev install.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Generate the Prisma client (writes engines into node_modules/.prisma/client).
COPY prisma ./prisma
RUN bunx prisma generate

# ============================================================================
# Stage 2: minimal runtime — production deps only, plus generated client
# ============================================================================
FROM oven/bun:1.3-alpine AS runtime

WORKDIR /app

RUN apk add --no-cache libstdc++ openssl ca-certificates

# Install only production deps. This drops typescript (~23 MB peer dep) +
# @types/* (devDeps). Keeps @prisma/client, prisma CLI (for migrate deploy
# at boot), and json-logic-js.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Bring in the generated Prisma client (client.js + engine binaries) from
# the builder. `bun install` does not run `prisma generate`, so we must
# copy this in or queries crash on the first call.
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

# Application source. `.dockerignore` already excludes tests, docs, examples.
COPY prisma ./prisma
COPY src ./src

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

# On boot: migrate, seed taxonomy + actions + fields, seed sample rules,
# then start the server. All seeds are idempotent upserts.
CMD bunx prisma migrate deploy \
 && bun run prisma/seed.ts \
 && bun run prisma/seedRules.ts \
 && bun run src/server.ts
