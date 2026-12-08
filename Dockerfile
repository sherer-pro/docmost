# syntax=docker/dockerfile:1.6@sha256:ac85f380a63b13dfcefa89046420e1781752bab202122f8f50032edf31be0021

FROM node:22.23.5-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS node-base
ARG BUILD_VERSION=dev
ARG BUILD_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/sherer-pro/docmost" \
      org.opencontainers.image.version="${BUILD_VERSION}" \
      org.opencontainers.image.revision="${BUILD_REVISION}"

RUN apt-get -o APT::Update::Error-Mode=any update \
  && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade \
  && rm -rf /var/lib/apt/lists/*

# Build the released Expat source against Trixie's libc and package ABI. Keep
# the Debian packaging and its test suite, without enabling another apt suite.
FROM node-base AS expat-package
WORKDIR /build
ADD --checksum=sha256:cbbbdbec639a88d42326901157cfb8e63f0ddf4ecb53a29fd9b294c34fa6a8a6 https://snapshot.debian.org/file/7a9963e938f9eccdea3a54629602d819e2835d39 expat_2.11.0-2.dsc
ADD --checksum=sha256:4b85df712560046e50a272887c0d558ad0c58528dd49fd40cae3630993d4e813 https://snapshot.debian.org/file/325248d2fc4ddc6bf8df67d4057dca2275675062 expat_2.11.0.orig.tar.gz
ADD --checksum=sha256:977704c1bc582ad0aba847aa2c78afa50bb30e3f62172de3065798996ace6f67 https://snapshot.debian.org/file/537562a5bb452efd4d0cc44af00d25cd0d6ddc8a expat_2.11.0-2.debian.tar.xz
RUN apt-get -o APT::Update::Error-Mode=any update \
  && apt-get install -y --no-install-recommends build-essential debhelper docbook-to-man docbook2x \
  && dpkg-source -x expat_2.11.0-2.dsc expat \
  && cd expat \
  && sed -i '1s/(2.11.0-2)/(2.11.0-2~docmost13.1)/' debian/changelog \
  && dpkg-buildpackage -B -us -uc -j2 \
  && mkdir /out \
  && cp ../libexpat1_*.deb /out/
COPY scripts/check-expat-abi.c /tmp/check-expat-abi.c
RUN make -C expat/build -j2 check \
  && dpkg -i /out/libexpat1_*.deb \
  && cc -Iexpat/debian/libexpat1-dev/usr/include /tmp/check-expat-abi.c -l:libexpat.so.1 -o /tmp/check-expat \
  && /tmp/check-expat \
  && cc -DXML_UNICODE -Iexpat/debian/libexpat1-dev/usr/include /tmp/check-expat-abi.c -l:libexpatw.so.1 -o /tmp/check-expatw \
  && /tmp/check-expatw

FROM node-base AS build-base

RUN npm install -g pnpm@10.4.0

FROM build-base AS builder

WORKDIR /app

# 1) Copy only dependency-defining files first to maximize layer cache reuse.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/*/package.json ./apps/
COPY packages/*/package.json ./packages/

# 2) Installation mode:
#    - PNPM_OFFLINE=1 (default): install from cache without network access
#    - PNPM_OFFLINE=0: allow network access in CI/production
ARG PNPM_OFFLINE=1

# 3) Pre-populate pnpm store (downloads only when cache is missing).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm fetch --frozen-lockfile

# 4) Copy source files.
COPY . .

# 5) Install dependencies (offline locally, online in production/CI).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    if [ "$PNPM_OFFLINE" = "1" ]; then \
      pnpm install --frozen-lockfile --offline; \
    else \
      pnpm install --frozen-lockfile; \
    fi

# 6) Build.
RUN pnpm build

FROM build-base AS runtime-dependencies

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY apps/server/package.json ./apps/server/package.json
COPY packages/editor-ext/package.json ./packages/editor-ext/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json

ARG PNPM_OFFLINE=1

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm fetch --prod --frozen-lockfile && \
    if [ "$PNPM_OFFLINE" = "1" ]; then \
      pnpm install --frozen-lockfile --prod --offline; \
    else \
      pnpm install --frozen-lockfile --prod; \
    fi && \
    (cd apps/server && node -e "require('@napi-rs/canvas')")

FROM node-base AS installer

RUN --mount=type=bind,from=expat-package,source=/out,target=/tmp/expat \
  apt-get -o APT::Update::Error-Mode=any update \
  && apt-get install -y --no-install-recommends \
    bash \
    chromium \
    curl \
    fonts-dejavu-core \
    fonts-liberation \
    fonts-noto-cjk \
    fonts-noto-color-emoji \
  && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libexpat1)" lt 2.11.0; then \
       apt-get install -y --no-install-recommends /tmp/expat/libexpat1_*.deb; \
     fi \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV PDF_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
ENV PDF_RENDER_TIMEOUT_MS=60000
ENV NODE_ENV=production

# Copy apps
COPY --chown=node:node --from=builder /app/apps/server/dist /app/apps/server/dist
COPY --chown=node:node --from=builder /app/apps/client/dist /app/apps/client/dist
COPY --chown=node:node --from=builder /app/apps/server/package.json /app/apps/server/package.json
COPY --chown=node:node --from=runtime-dependencies /app/apps/server/node_modules /app/apps/server/node_modules

# Copy packages
COPY --chown=node:node --from=builder /app/packages/editor-ext/dist /app/packages/editor-ext/dist
COPY --chown=node:node --from=builder /app/packages/editor-ext/package.json /app/packages/editor-ext/package.json
COPY --chown=node:node --from=runtime-dependencies /app/packages/editor-ext/node_modules /app/packages/editor-ext/node_modules
COPY --chown=node:node --from=builder /app/packages/api-contract/dist /app/packages/api-contract/dist
COPY --chown=node:node --from=builder /app/packages/api-contract/package.json /app/packages/api-contract/package.json

# Copy production dependencies without carrying package-manager tooling into runtime.
COPY --chown=node:node --from=runtime-dependencies /app/node_modules /app/node_modules

# PDF ingestion imports pdfjs-dist before it opens a document. Fail the image
# build if pnpm's platform-optional canvas binding is absent from the runtime
# dependency layer instead of shipping an image where every PDF is unreadable.
RUN cd apps/server \
  && node -e "require('@docmost/editor-ext/server')" \
  && node --input-type=module -e "await import('pdfjs-dist/legacy/build/pdf.mjs'); await import('@napi-rs/canvas')"

RUN find /app/apps /app/packages -type f \( -name '*.map' -o -name '*.d.ts' \) -delete \
  && find /app/node_modules -type f \( -name '.env' -o -name '.env.*' \) -delete

RUN rm -rf \
      /usr/local/lib/node_modules/npm \
      /usr/local/lib/node_modules/corepack \
  && rm -f \
      /usr/local/bin/npm \
      /usr/local/bin/npx \
      /usr/local/bin/corepack \
      /usr/local/bin/pnpm \
      /usr/local/bin/pnpx \
      /usr/local/bin/yarn \
      /usr/local/bin/yarnpkg

RUN install -d -o node -g node -m 0700 /run/docmost-pdf \
  && mkdir -p /app/data/storage && chown -R node:node /app/data

USER node

VOLUME ["/app/data/storage"]

EXPOSE 3000

CMD ["node", "apps/server/dist/apps/server/src/runtime/process-supervisor.js"]
