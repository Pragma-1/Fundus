# syntax=docker/dockerfile:1.7
# Built on Alpine; all native modules (Argon2, Next.js' compiler, Tailwind) ship prebuilt musl
# binaries, so no compiler is needed. The image that runs has no shell, no BusyBox and no package
# manager: only the Node.js runtime, the few libraries it links against, and the wiki.
FROM node:22-alpine3.23 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: no third-party install scripts run during the build.
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1 WIKI_DATA_DIR=/tmp/build-data
COPY tsconfig.json next.config.ts postcss.config.mjs ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# The runtime file system, assembled in /rootfs. The libraries come from Alpine's packages, installed
# with their package database, so image scanners see exactly what is there.
FROM node:22-alpine3.23 AS rootfs
RUN apk upgrade --no-cache \
 && mkdir -p /rootfs/etc/apk \
 && cp -a /etc/apk/keys /etc/apk/repositories /rootfs/etc/apk/ \
 && apk add --no-cache --root /rootfs --initdb --no-scripts \
      alpine-release musl libgcc libstdc++ ca-certificates-bundle \
 && rm -rf /rootfs/etc/apk/keys /rootfs/etc/apk/repositories /rootfs/etc/apk/cache /rootfs/var/cache/apk \
 && mkdir -p /rootfs/usr/local/bin /rootfs/app /rootfs/data /rootfs/tmp \
 && cp /usr/local/bin/node /rootfs/usr/local/bin/node \
 && chmod 700 /rootfs/data && chmod 1777 /rootfs/tmp
# Application files stay root-owned and read-only for the runtime user.
COPY --from=build /app/.next/standalone /rootfs/app/
COPY --from=build /app/.next/static /rootfs/app/.next/static
COPY docker-entrypoint.cjs fundus-cli.cjs /rootfs/app/
# Fail the build, not the first start, if the runtime is missing anything: Node.js itself, full ICU
# (dates in German and English, time zones), Argon2 (native), PostgreSQL client, TLS, workers.
RUN chroot /rootfs /usr/local/bin/node -e ' \
  const assert = require("node:assert"); \
  assert.match(new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", month: "long" }).format(0), /Januar/); \
  const argon2 = require("/app/node_modules/@node-rs/argon2"); \
  assert.ok(argon2.verifySync(argon2.hashSync("x"), "x")); \
  require("/app/node_modules/pg"); \
  require("node:tls").createSecureContext(); \
  new (require("node:worker_threads").Worker)("process.exit(0)", { eval: true }).on("exit", (c) => process.exit(c)); \
  console.log("runtime ok:", process.version, process.versions.icu);'

FROM scratch AS runner
LABEL org.opencontainers.image.title="Fundus" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/Pragma-1/Fundus" \
      org.opencontainers.image.url="https://github.com/Pragma-1/Fundus" \
      org.opencontainers.image.description="Self-hosted Markdown wiki with 2FA, live updates and read-only public mode"
COPY --from=rootfs /rootfs/ /
ENV PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp \
    NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 WIKI_DATA_DIR=/data
WORKDIR /app
# No USER line on purpose: the entrypoint starts as root, applies PUID/PGID to /data, then drops root.
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["node", "docker-entrypoint.cjs"]
