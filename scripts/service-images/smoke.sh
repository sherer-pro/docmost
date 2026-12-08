#!/usr/bin/env bash
set -euo pipefail

service=${1:?expected postgres or typesense}
image=${2:?expected an image reference}
case "$service" in
  postgres)
    container=$(docker run -d --network none --tmpfs /var/lib/postgresql \
      -e POSTGRES_HOST_AUTH_METHOD=trust "$image")
    probe() {
      docker exec --user postgres "$container" psql -X -h 127.0.0.1 -d postgres -Atc \
        "select current_setting('server_version_num')::integer / 10000" | grep -Fxq 18
    }
    ;;
  typesense)
    container=$(docker run -d --network none --read-only --cap-drop ALL \
      --security-opt no-new-privileges --tmpfs /data --tmpfs /tmp \
      --entrypoint /opt/typesense-server "$image" --data-dir=/data \
      --api-key=isolated-smoke --api-port=8108 --thread-pool-size=8)
    probe() {
      docker exec "$container" bash -ec 'exec 3<>/dev/tcp/127.0.0.1/8108
        printf "GET /health HTTP/1.0\r\nHost: localhost\r\n\r\n" >&3
        grep -Fq "\"ok\":true" <&3'
    }
    ;;
  *) echo "Unsupported service: $service" >&2; exit 2 ;;
esac
trap 'docker rm -fv "$container" >/dev/null' EXIT
for ((attempt=0; attempt<60; attempt++)); do
  if probe >/dev/null 2>&1; then
    echo "$service smoke passed"
    exit 0
  fi
  sleep 1
done
echo "$service did not become ready in its isolated container" >&2
exit 1
