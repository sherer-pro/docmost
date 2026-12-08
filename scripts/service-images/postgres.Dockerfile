# syntax=docker/dockerfile:1.6@sha256:ac85f380a63b13dfcefa89046420e1781752bab202122f8f50032edf31be0021
FROM golang:1.26.11-trixie@sha256:9d04cecbc3a5e9781700b86e19d52cb120f13a4bd201f5efb35de29e4c25ba1d AS gosu
# Upstream gosu 1.20, authenticated by the Go checksum database.
ENV GOTOOLCHAIN=local CGO_ENABLED=0
RUN set -eu; \
    module=github.com/tianon/gosu@v0.0.0-20261025094355-29b939aa5bd4; \
    go mod download -json "$module" > /tmp/gosu-module.json; \
    grep -F '"Sum": "h1:1SHWv8GcArm5ipwzlVf6Xp4e9mAvzBVlfrkxJTCh4jc="' /tmp/gosu-module.json > /dev/null; \
    GOBIN=/out go install -trimpath -ldflags='-s -w' "$module"; \
    /out/gosu --version | grep -F '1.20 (go1.26.11 on linux/'

FROM postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328
COPY --from=gosu /out/gosu /usr/local/bin/gosu
RUN set -eu; \
    version='3.5.10-1~deb13u1'; \
    apt-get update; \
    apt-get install -y --no-install-recommends --only-upgrade \
        "libssl3t64=$version" "openssl=$version" "openssl-provider-legacy=$version"; \
    rm -rf /var/lib/apt/lists/*; \
    gosu postgres postgres --version
